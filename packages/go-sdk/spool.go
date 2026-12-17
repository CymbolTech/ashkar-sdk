package ashkar

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"sort"
	"sync"
	"time"
)

type spoolItem struct {
	EventID    string `json:"eventId"`
	Payload    []byte `json:"payload"`
	Attempts   int    `json:"attempts"`
	Available  int64  `json:"availableAt"`
	CreatedAt  int64  `json:"createdAt"`
	storedPath string
}

type diskSpool struct {
	path      string
	maxEvents int
	maxBytes  int64
	mu        sync.Mutex
}

func openSpool(path string, maxEvents int, maxBytes int64) (*diskSpool, error) {
	if path == "" {
		return nil, errors.New("spool path is required")
	}
	if err := os.MkdirAll(path, 0o700); err != nil {
		return nil, err
	}
	return &diskSpool{path: path, maxEvents: max(1, maxEvents), maxBytes: max(1024, maxBytes)}, nil
}

func (spool *diskSpool) enqueue(eventID string, payload []byte) error {
	spool.mu.Lock()
	defer spool.mu.Unlock()
	now := time.Now().UnixNano()
	item := spoolItem{EventID: eventID, Payload: payload, Available: now, CreatedAt: now}
	if err := spool.write(item); err != nil {
		return err
	}
	return spool.enforceBounds()
}

func (spool *diskSpool) nextReady(now time.Time) (*spoolItem, error) {
	spool.mu.Lock()
	defer spool.mu.Unlock()
	items, err := spool.items()
	if err != nil {
		return nil, err
	}
	for _, item := range items {
		if item.Available <= now.UnixNano() {
			copy := item
			return &copy, nil
		}
	}
	return nil, nil
}

func (spool *diskSpool) acknowledge(eventID string) error {
	spool.mu.Lock()
	defer spool.mu.Unlock()
	return removeIfExists(filepath.Join(spool.path, eventID+".json"))
}

func (spool *diskSpool) retry(eventID string, delay time.Duration) error {
	spool.mu.Lock()
	defer spool.mu.Unlock()
	item, err := spool.read(filepath.Join(spool.path, eventID+".json"))
	if err != nil {
		return err
	}
	item.Attempts++
	item.Available = time.Now().Add(max(0, delay)).UnixNano()
	return spool.write(item)
}

func (spool *diskSpool) retryNow() error {
	spool.mu.Lock()
	defer spool.mu.Unlock()
	items, err := spool.items()
	if err != nil {
		return err
	}
	for _, item := range items {
		item.Available = 0
		if err := spool.write(item); err != nil {
			return err
		}
	}
	return nil
}

func (spool *diskSpool) size() int {
	spool.mu.Lock()
	defer spool.mu.Unlock()
	items, err := spool.items()
	if err != nil {
		return 0
	}
	return len(items)
}

func (spool *diskSpool) items() ([]spoolItem, error) {
	entries, err := os.ReadDir(spool.path)
	if err != nil {
		return nil, err
	}
	items := make([]spoolItem, 0, len(entries))
	for _, entry := range entries {
		if entry.IsDir() || filepath.Ext(entry.Name()) != ".json" {
			continue
		}
		item, readErr := spool.read(filepath.Join(spool.path, entry.Name()))
		if readErr == nil {
			items = append(items, item)
		}
	}
	sort.Slice(items, func(left, right int) bool { return items[left].CreatedAt < items[right].CreatedAt })
	return items, nil
}

func (spool *diskSpool) enforceBounds() error {
	for {
		items, err := spool.items()
		if err != nil {
			return err
		}
		var total int64
		for _, item := range items {
			total += int64(len(item.Payload))
		}
		if len(items) <= spool.maxEvents && total <= spool.maxBytes {
			return nil
		}
		if len(items) == 0 {
			return nil
		}
		if err := removeIfExists(items[0].storedPath); err != nil {
			return err
		}
	}
}

func (spool *diskSpool) read(path string) (spoolItem, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return spoolItem{}, err
	}
	var item spoolItem
	if err := json.Unmarshal(data, &item); err != nil {
		return spoolItem{}, err
	}
	item.storedPath = path
	return item, nil
}

func (spool *diskSpool) write(item spoolItem) error {
	data, err := json.Marshal(item)
	if err != nil {
		return err
	}
	path := filepath.Join(spool.path, item.EventID+".json")
	temporary := path + ".tmp"
	if err := os.WriteFile(temporary, data, 0o600); err != nil {
		return err
	}
	return os.Rename(temporary, path)
}

func removeIfExists(path string) error {
	err := os.Remove(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	return err
}
