use std::path::{Path, PathBuf};

use anyhow::{bail, Context, Result};
use serde_json::Value;

use uuid::Uuid;

use crate::api::ApiClient;

use super::context;

const MAX_SOURCE_MAP_BYTES: u64 = 20 * 1024 * 1024;

pub(crate) struct UploadReport {
    pub(crate) files: Vec<PathBuf>,
}

pub(crate) async fn upload(
    api: &ApiClient,
    build_path: &Path,
    project: Option<Uuid>,
    release: &str,
    url_prefix: &str,
    dry_run: bool,
) -> Result<UploadReport> {
    if release.trim().is_empty() {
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
    let mut source_maps = Vec::new();
    collect_source_maps(&root, &mut source_maps)?;
    source_maps.sort();
    if source_maps.is_empty() {
        bail!("no .map files were found under {}", root.display());
    }

    println!(
        "{} {} source map(s) for release {}:",
        if dry_run { "Would upload" } else { "Uploading" },
        source_maps.len(),
        release.trim()
    );
    let mut processed_events = 0;
    let mut resolved_frames = 0;
    for path in &source_maps {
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
        let minified_url = generated_url(&root, path, &json, url_prefix)?;
        let relative = path.strip_prefix(&root).unwrap_or(path);
        if dry_run {
            println!("  {} → {minified_url}", relative.display());
            continue;
        }
        let result =
            api.upload_source_map(project_id, release.trim(), &minified_url, path, bytes).await?;
        processed_events += result.processing.processed_events;
        resolved_frames += result.processing.resolved_frames;
        println!("  ✓ {} → {minified_url}", relative.display());
    }
    if dry_run {
        println!("\nDry run complete. No artifacts were uploaded.");
    } else {
        println!(
            "\n✓ Source maps ready · {resolved_frames} frame(s) restored across {processed_events} existing event(s)"
        );
    }
    Ok(UploadReport { files: source_maps })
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

    use super::generated_url;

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
