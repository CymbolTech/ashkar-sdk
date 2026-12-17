package ashkar

import (
	"path/filepath"
	"testing"
	"time"
)

func TestSpoolSurvivesReopenAndEvictsOldest(t *testing.T) {
	path := filepath.Join(t.TempDir(), "events")
	spool, err := openSpool(path, 2, 10_000)
	if err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{"first", "second", "third"} {
		if err := spool.enqueue(id, []byte(`{"message":"`+id+`"}`)); err != nil {
			t.Fatal(err)
		}
		time.Sleep(time.Millisecond)
	}

	reopened, err := openSpool(path, 2, 10_000)
	if err != nil {
		t.Fatal(err)
	}
	if reopened.size() != 2 {
		t.Fatalf("size = %d", reopened.size())
	}
	item, err := reopened.nextReady(time.Now())
	if err != nil || item == nil || item.EventID != "second" {
		t.Fatalf("oldest retained item = %#v, %v", item, err)
	}
}

func TestSpoolRetryDelaysItem(t *testing.T) {
	spool, err := openSpool(filepath.Join(t.TempDir(), "events"), 10, 10_000)
	if err != nil {
		t.Fatal(err)
	}
	if err := spool.enqueue("event", []byte("{}")); err != nil {
		t.Fatal(err)
	}
	if err := spool.retry("event", time.Minute); err != nil {
		t.Fatal(err)
	}
	if item, _ := spool.nextReady(time.Now()); item != nil {
		t.Fatal("retrying item was immediately visible")
	}
	if err := spool.retryNow(); err != nil {
		t.Fatal(err)
	}
	item, err := spool.nextReady(time.Now())
	if err != nil || item == nil || item.Attempts != 1 {
		t.Fatalf("retry item = %#v, %v", item, err)
	}
}
