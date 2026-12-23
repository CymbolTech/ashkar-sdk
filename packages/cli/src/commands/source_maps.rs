use std::{
    collections::{HashMap, HashSet, VecDeque},
    path::{Path, PathBuf},
};

use anyhow::{bail, Context, Result};
use serde_json::Value;
use sha2::{Digest, Sha256};
use tokio::task::JoinSet;
use uuid::Uuid;

use crate::api::{self, ApiClient, SourceMapChecksum, SourceMapFile};

use super::context;

const MAX_SOURCE_MAP_BYTES: u64 = 20 * 1024 * 1024;
/// The check endpoint accepts at most this many artifacts per request.
const CHECK_CHUNK: usize = 1000;
/// The batch endpoint accepts at most 100 files and 64 MiB per request. Keeping the file bytes at
/// half the request limit leaves room for multipart overhead and keeps one slow request short.
const BATCH_MAX_FILES: usize = 100;
const BATCH_MAX_BYTES: u64 = 32 * 1024 * 1024;
/// Uploads running at the same time unless `--concurrency` says otherwise.
pub(crate) const DEFAULT_CONCURRENCY: usize = 4;

pub(crate) struct UploadReport {
    /// Every source map found under the build directory, whether it was uploaded, already present
    /// or reused, so `--delete-after-upload` removes all of them from the build output.
    pub(crate) files: Vec<PathBuf>,
}

/// A validated source map. Only metadata is kept; the bytes are read again when the map is sent,
/// so a build with hundreds of maps never holds all of them in memory.
#[derive(Debug, Clone)]
struct SourceMap {
    path: PathBuf,
    relative: String,
    minified_url: String,
    checksum: String,
    size: u64,
}

enum Unit {
    Batch { number: usize, maps: Vec<SourceMap> },
    Single(SourceMap),
}

enum Finished {
    Batch {
        number: usize,
        uploaded: usize,
        bytes: u64,
    },
    /// The server has no batch endpoint; these maps still need the single-file endpoint.
    BatchUnsupported(Vec<SourceMap>),
    Single(SourceMap),
}

pub(crate) async fn upload(
    api: &ApiClient,
    build_path: &Path,
    project: Option<Uuid>,
    release: &str,
    url_prefix: &str,
    dry_run: bool,
    concurrency: usize,
) -> Result<UploadReport> {
    let release = release.trim();
    if release.is_empty() {
        bail!("release cannot be empty");
    }
    let project_id = context::project_id(project)?;
    if std::fs::symlink_metadata(build_path)
        .with_context(|| format!("build directory {} does not exist", build_path.display()))?
        .file_type()
        .is_symlink()
    {
        bail!("build directory cannot be a symbolic link");
    }
    let root = build_path
        .canonicalize()
        .with_context(|| format!("build directory {} does not exist", build_path.display()))?;
    if !root.is_dir() {
        bail!("{} is not a directory", root.display());
    }
    let mut paths = Vec::new();
    collect_source_maps(&root, &mut paths)?;
    paths.sort();
    if paths.is_empty() {
        bail!("no .map files were found under {}", root.display());
    }

    let maps = paths.iter().map(|path| inspect(&root, path, url_prefix)).collect::<Result<_>>()?;
    let maps = unique_by_url(maps);

    if dry_run {
        println!("Would upload {} source map(s) for release {release}:", maps.len());
        for map in &maps {
            println!("  {} → {}", map.relative, map.minified_url);
        }
        println!("\nDry run complete. No artifacts were uploaded.");
        return Ok(UploadReport { files: paths });
    }

    println!("Checking {} source map(s) for release {release}", maps.len());
    let found = maps.len();
    let (to_upload, present, reused, batch_supported) =
        match check(api, project_id, release, &maps).await? {
            Some(check) => {
                let missing: HashSet<String> = check.missing.into_iter().collect();
                let to_upload: Vec<SourceMap> =
                    maps.into_iter().filter(|map| missing.contains(&map.minified_url)).collect();
                (to_upload, check.present, check.reused, true)
            }
            None => {
                println!("This Ashkar server cannot check source maps; uploading all of them.");
                (maps, 0, 0, false)
            }
        };
    println!(
        "{found} found · {present} already present · {reused} reused · {} to upload",
        to_upload.len()
    );

    // Uploaded or reused maps make Ashkar queue a re-symbolication of the release's events.
    let stored_new_maps = reused > 0 || !to_upload.is_empty();
    if to_upload.is_empty() {
        println!("\n✓ Nothing to upload; Ashkar already has every source map for {release}");
    } else {
        let count = to_upload.len();
        send(api, project_id, release, to_upload, concurrency, batch_supported).await?;
        println!("\n✓ Uploaded {count} source map(s) for {release}");
    }
    if stored_new_maps {
        println!("Ashkar re-symbolicates existing events for this release in the background.");
    }
    Ok(UploadReport { files: paths })
}

/// Reads one map once to validate it, work out its URL and hash it. The bytes are dropped after.
fn inspect(root: &Path, path: &Path, url_prefix: &str) -> Result<SourceMap> {
    let metadata = std::fs::metadata(path)?;
    if metadata.len() == 0 || metadata.len() > MAX_SOURCE_MAP_BYTES {
        bail!("{} must be between 1 byte and 20 MB", path.display());
    }
    let bytes = std::fs::read(path)?;
    let json: Value = serde_json::from_slice(&bytes)
        .with_context(|| format!("{} is not valid JSON", path.display()))?;
    if json.get("version").and_then(Value::as_u64) != Some(3) {
        bail!("{} is not a Source Map v3 artifact", path.display());
    }
    Ok(SourceMap {
        path: path.to_owned(),
        relative: path.strip_prefix(root).unwrap_or(path).display().to_string(),
        minified_url: generated_url(root, path, &json, url_prefix)?,
        checksum: checksum(&bytes),
        size: bytes.len() as u64,
    })
}

/// Two maps that resolve to the same minified URL would overwrite each other on the server. The
/// one-by-one upload used to let the last one win; keep that, and say so.
fn unique_by_url(maps: Vec<SourceMap>) -> Vec<SourceMap> {
    let mut last_index: HashMap<String, usize> = HashMap::new();
    for (index, map) in maps.iter().enumerate() {
        if let Some(previous) = last_index.insert(map.minified_url.clone(), index) {
            eprintln!(
                "! {} and {} both map to {}; uploading only {}",
                maps[previous].relative, map.relative, map.minified_url, map.relative
            );
        }
    }
    maps.into_iter()
        .enumerate()
        .filter(|(index, map)| last_index.get(&map.minified_url) == Some(index))
        .map(|(_, map)| map)
        .collect()
}

fn checksum(bytes: &[u8]) -> String {
    Sha256::digest(bytes).iter().map(|byte| format!("{byte:02x}")).collect()
}

/// Asks the server which maps it still needs. `None` means the server has no check endpoint.
async fn check(
    api: &ApiClient,
    project_id: Uuid,
    release: &str,
    maps: &[SourceMap],
) -> Result<Option<api::SourceMapCheck>> {
    let mut total = api::SourceMapCheck::default();
    for chunk in maps.chunks(CHECK_CHUNK) {
        let artifacts: Vec<_> = chunk
            .iter()
            .map(|map| SourceMapChecksum {
                minified_url: &map.minified_url,
                checksum: &map.checksum,
            })
            .collect();
        let result = api::with_retries("source map check", || {
            api.check_source_maps(project_id, release, &artifacts)
        })
        .await?;
        let Some(result) = result else { return Ok(None) };
        total.missing.extend(result.missing);
        total.present += result.present;
        total.reused += result.reused;
    }
    Ok(Some(total))
}

/// Uploads `maps` in batches, at most `concurrency` requests at a time. Falls back to the
/// single-file endpoint (with the same bound) when the server has no batch endpoint.
async fn send(
    api: &ApiClient,
    project_id: Uuid,
    release: &str,
    maps: Vec<SourceMap>,
    concurrency: usize,
    mut batch_supported: bool,
) -> Result<()> {
    let concurrency = concurrency.max(1);
    let total_maps = maps.len();
    let mut queue: VecDeque<Unit> = if batch_supported {
        let batches = plan_batches(maps, BATCH_MAX_FILES, BATCH_MAX_BYTES);
        let total = batches.len();
        println!("Uploading {total_maps} map(s) in {total} batch(es), {concurrency} at a time");
        batches
            .into_iter()
            .enumerate()
            .map(|(index, maps)| Unit::Batch { number: index + 1, maps })
            .collect()
    } else {
        println!("Uploading {total_maps} map(s) one by one, {concurrency} at a time");
        maps.into_iter().map(Unit::Single).collect()
    };
    let total_batches = queue.len();
    let mut singles_done = 0;
    let mut running = JoinSet::new();
    loop {
        while running.len() < concurrency {
            let Some(unit) = queue.pop_front() else { break };
            let unit = match unit {
                Unit::Batch { maps, .. } if !batch_supported => {
                    // Expand in place so the order of the remaining work is kept.
                    for map in maps.into_iter().rev() {
                        queue.push_front(Unit::Single(map));
                    }
                    continue;
                }
                unit => unit,
            };
            let api = api.clone();
            let release = release.to_owned();
            running.spawn(async move {
                run_unit(&api, project_id, &release, unit, total_batches).await
            });
        }
        let Some(finished) = running.join_next().await else { break };
        match finished.context("an upload task stopped unexpectedly")?? {
            Finished::Batch { number, uploaded, bytes } => {
                println!(
                    "  ✓ batch {number}/{total_batches} · {uploaded} map(s) · {}",
                    format_size(bytes)
                );
            }
            Finished::BatchUnsupported(maps) => {
                if batch_supported {
                    batch_supported = false;
                    println!(
                        "This Ashkar server has no batch upload endpoint; uploading the remaining maps one by one."
                    );
                }
                queue.extend(maps.into_iter().map(Unit::Single));
            }
            Finished::Single(map) => {
                singles_done += 1;
                println!("  ✓ map {singles_done} · {} → {}", map.relative, map.minified_url);
            }
        }
    }
    Ok(())
}

async fn run_unit(
    api: &ApiClient,
    project_id: Uuid,
    release: &str,
    unit: Unit,
    total_batches: usize,
) -> Result<Finished> {
    match unit {
        Unit::Batch { number, maps } => {
            let label = format!("batch {number}/{total_batches}");
            let uploaded = api::with_retries(&label, || async {
                let files = maps.iter().map(read_for_upload).collect::<Result<Vec<_>>>()?;
                api.upload_source_map_batch(project_id, release, files).await
            })
            .await
            .with_context(|| format!("{label} failed"))?;
            Ok(match uploaded {
                Some(uploaded) => Finished::Batch {
                    number,
                    uploaded,
                    bytes: maps.iter().map(|map| map.size).sum(),
                },
                None => Finished::BatchUnsupported(maps),
            })
        }
        Unit::Single(map) => {
            api::with_retries(&map.relative, || async {
                api.upload_source_map(project_id, release, read_for_upload(&map)?).await
            })
            .await
            .with_context(|| format!("uploading {} failed", map.relative))?;
            Ok(Finished::Single(map))
        }
    }
}

/// Reads a map again for sending and makes sure it did not change since it was checked.
fn read_for_upload(map: &SourceMap) -> Result<SourceMapFile> {
    let bytes = std::fs::read(&map.path)
        .with_context(|| format!("could not read {}", map.path.display()))?;
    if checksum(&bytes) != map.checksum {
        bail!("{} changed while it was being uploaded", map.path.display());
    }
    Ok(SourceMapFile {
        minified_url: map.minified_url.clone(),
        file_name: map
            .path
            .file_name()
            .and_then(|value| value.to_str())
            .unwrap_or("source-map.json")
            .to_owned(),
        bytes,
    })
}

/// Groups maps in order into batches of at most `max_files` files and `max_bytes` bytes. A map
/// larger than `max_bytes` gets a batch of its own.
fn plan_batches(maps: Vec<SourceMap>, max_files: usize, max_bytes: u64) -> Vec<Vec<SourceMap>> {
    let mut batches = Vec::new();
    let mut current: Vec<SourceMap> = Vec::new();
    let mut current_bytes = 0;
    for map in maps {
        if !current.is_empty()
            && (current.len() >= max_files || current_bytes + map.size > max_bytes)
        {
            batches.push(std::mem::take(&mut current));
            current_bytes = 0;
        }
        current_bytes += map.size;
        current.push(map);
    }
    if !current.is_empty() {
        batches.push(current);
    }
    batches
}

fn format_size(bytes: u64) -> String {
    let mebibytes = bytes as f64 / (1024.0 * 1024.0);
    if mebibytes >= 1.0 {
        format!("{mebibytes:.1} MiB")
    } else {
        format!("{:.1} KiB", bytes as f64 / 1024.0)
    }
}

pub(crate) fn delete_uploaded_files(report: &UploadReport) -> Result<()> {
    for path in &report.files {
        std::fs::remove_file(path)
            .with_context(|| format!("could not remove uploaded source map {}", path.display()))?;
    }
    Ok(())
}

fn collect_source_maps(directory: &Path, output: &mut Vec<PathBuf>) -> Result<()> {
    for entry in std::fs::read_dir(directory)? {
        let entry = entry?;
        let file_type = entry.file_type()?;
        if file_type.is_symlink() {
            continue;
        }
        let path = entry.path();
        if file_type.is_dir() {
            collect_source_maps(&path, output)?;
        } else if path.extension().and_then(|value| value.to_str()) == Some("map") {
            output.push(path);
        }
    }
    Ok(())
}

fn generated_url(root: &Path, map_path: &Path, json: &Value, prefix: &str) -> Result<String> {
    let generated_file = json
        .get("file")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_owned)
        .unwrap_or_else(|| {
            map_path
                .file_name()
                .and_then(|value| value.to_str())
                .unwrap_or("bundle.js.map")
                .trim_end_matches(".map")
                .to_owned()
        });
    let generated = if generated_file.contains('/') || generated_file.contains('\\') {
        PathBuf::from(generated_file.replace('\\', "/"))
    } else {
        let relative_parent = map_path
            .parent()
            .and_then(|parent| parent.strip_prefix(root).ok())
            .unwrap_or_else(|| Path::new(""));
        relative_parent.join(generated_file)
    };
    let generated =
        generated.to_string_lossy().replace('\\', "/").trim_start_matches('/').to_owned();
    let prefix = prefix.trim().trim_end_matches('/');
    let prefix = if prefix.is_empty() { "/" } else { prefix };
    Ok(if prefix == "/" {
        format!("/{generated}")
    } else {
        format!("{}/{generated}", prefix.trim_end_matches('/'))
    })
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    use std::path::PathBuf;

    use super::{checksum, format_size, generated_url, plan_batches, unique_by_url, SourceMap};

    fn map(name: &str, size: u64) -> SourceMap {
        SourceMap {
            path: PathBuf::from(format!("/tmp/dist/{name}.map")),
            relative: format!("{name}.map"),
            minified_url: format!("/{name}"),
            checksum: String::new(),
            size,
        }
    }

    fn names(batches: &[Vec<SourceMap>]) -> Vec<Vec<&str>> {
        batches
            .iter()
            .map(|batch| batch.iter().map(|map| map.minified_url.as_str()).collect())
            .collect()
    }

    #[test]
    fn splits_batches_by_file_count() {
        let maps = (0..250).map(|index| map(&format!("{index}.js"), 10)).collect();
        let batches = plan_batches(maps, 100, 1_000_000);
        assert_eq!(batches.iter().map(Vec::len).collect::<Vec<_>>(), [100, 100, 50]);
        assert_eq!(batches[2][0].minified_url, "/200.js");
    }

    #[test]
    fn splits_batches_by_bytes_and_isolates_oversized_maps() {
        let maps = vec![map("a.js", 40), map("b.js", 50), map("c.js", 150), map("d.js", 30)];
        let batches = plan_batches(maps, 100, 100);
        assert_eq!(names(&batches), [vec!["/a.js", "/b.js"], vec!["/c.js"], vec!["/d.js"]]);
    }

    #[test]
    fn fills_a_batch_up_to_the_byte_budget() {
        let maps = vec![map("a.js", 60), map("b.js", 40), map("c.js", 1)];
        let batches = plan_batches(maps, 100, 100);
        assert_eq!(names(&batches), [vec!["/a.js", "/b.js"], vec!["/c.js"]]);
        assert!(plan_batches(Vec::new(), 100, 100).is_empty());
    }

    #[test]
    fn formats_sizes_for_logs() {
        assert_eq!(format_size(512), "0.5 KiB");
        assert_eq!(format_size(3 * 1024 * 1024 + 512 * 1024), "3.5 MiB");
    }

    #[test]
    fn hashes_with_lowercase_hex_sha256() {
        assert_eq!(
            checksum(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }

    #[test]
    fn keeps_the_last_map_for_a_duplicated_url() {
        let mut first = map("app.js", 1);
        first.relative = "a/app.js.map".to_owned();
        let mut second = map("app.js", 2);
        second.relative = "b/app.js.map".to_owned();
        let unique = unique_by_url(vec![first, map("other.js", 3), second]);
        assert_eq!(
            unique.iter().map(|map| map.relative.as_str()).collect::<Vec<_>>(),
            ["other.js.map", "b/app.js.map"]
        );
    }

    #[test]
    fn builds_generated_urls_from_the_artifact_location() {
        let json = serde_json::json!({ "version": 3, "file": "app.js" });
        assert_eq!(
            generated_url(
                Path::new("/tmp/dist"),
                Path::new("/tmp/dist/assets/app.js.map"),
                &json,
                "/static"
            )
            .unwrap(),
            "/static/assets/app.js"
        );
    }
}
