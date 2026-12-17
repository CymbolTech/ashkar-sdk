use std::{path::Path, process::Command};

use anyhow::{bail, Context, Result};
use serde_json::Value;
use uuid::Uuid;

use crate::api::{ApiClient, Release};

use super::context;

#[derive(Debug, Clone)]
pub(crate) struct ReleaseMetadata {
    pub(crate) name: String,
    pub(crate) commit_sha: Option<String>,
    pub(crate) repository: Option<String>,
    pub(crate) environment: String,
}

pub(crate) async fn create(
    api: &ApiClient,
    project: Option<Uuid>,
    name: Option<&str>,
    commit_sha: Option<&str>,
    repository: Option<&str>,
    environment: Option<&str>,
) -> Result<Release> {
    let project_id = context::project_id(project)?;
    let metadata = detect(name, commit_sha, repository, environment)?;
    let release = api
        .create_release(
            project_id,
            &metadata.name,
            metadata.commit_sha.as_deref(),
            metadata.repository.as_deref(),
            Some(&metadata.environment),
        )
        .await?;
    println!("✓ Release {} is {}", release.name, release.status);
    if let Some(commit) = release.commit_sha.as_deref() {
        println!("  Commit:      {commit}");
    }
    if let Some(environment) = release.environment.as_deref() {
        println!("  Environment: {environment}");
    }
    Ok(release)
}

pub(crate) async fn finalize(
    api: &ApiClient,
    project: Option<Uuid>,
    name: Option<&str>,
) -> Result<Release> {
    let project_id = context::project_id(project)?;
    let name = release_name(name)?;
    let release = api.finalize_release(project_id, &name).await?;
    println!("✓ Finalized release {}", release.name);
    Ok(release)
}

pub(crate) fn detect(
    name: Option<&str>,
    commit_sha: Option<&str>,
    repository: Option<&str>,
    environment: Option<&str>,
) -> Result<ReleaseMetadata> {
    let commit_sha = clean(commit_sha).map(str::to_owned).or_else(git_commit);
    let repository = clean(repository)
        .map(str::to_owned)
        .or_else(git_repository)
        .map(|value| sanitize_repository(&value));
    let environment = clean(environment)
        .map(str::to_owned)
        .or_else(|| clean_env("ASHKAR_ENVIRONMENT"))
        .unwrap_or_else(|| "production".to_owned());
    Ok(ReleaseMetadata {
        name: release_name_with_commit(name, commit_sha.as_deref())?,
        commit_sha,
        repository,
        environment,
    })
}

pub(crate) fn release_name(explicit: Option<&str>) -> Result<String> {
    release_name_with_commit(explicit, git_commit().as_deref())
}

fn release_name_with_commit(explicit: Option<&str>, commit_sha: Option<&str>) -> Result<String> {
    if let Some(name) = clean(explicit).map(str::to_owned) {
        return Ok(name);
    }
    if let Some(name) = clean_env("ASHKAR_RELEASE") {
        return Ok(name);
    }
    if let Some((name, version)) = package_identity(Path::new("package.json"))? {
        return Ok(match commit_sha {
            Some(commit) => format!("{name}@{version}+{}", short_commit(commit)),
            None => format!("{name}@{version}"),
        });
    }
    if let Some(commit) = commit_sha {
        return Ok(format!("commit@{}", short_commit(commit)));
    }
    bail!("release could not be detected; pass --release or set ASHKAR_RELEASE")
}

fn package_identity(path: &Path) -> Result<Option<(String, String)>> {
    if !path.exists() {
        return Ok(None);
    }
    let body = std::fs::read(path).context("could not read package.json")?;
    let package: Value = serde_json::from_slice(&body).context("package.json is not valid JSON")?;
    let name = package
        .get("name")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty());
    let version = package
        .get("version")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty());
    Ok(name.zip(version).map(|(name, version)| (name.to_owned(), version.to_owned())))
}

fn git_commit() -> Option<String> {
    git(&["rev-parse", "HEAD"])
}

fn git_repository() -> Option<String> {
    git(&["config", "--get", "remote.origin.url"])
}

fn git(arguments: &[&str]) -> Option<String> {
    let output = Command::new("git").args(arguments).output().ok()?;
    if !output.status.success() {
        return None;
    }
    clean(Some(std::str::from_utf8(&output.stdout).ok()?)).map(str::to_owned)
}

fn sanitize_repository(value: &str) -> String {
    let Ok(mut url) = reqwest::Url::parse(value) else {
        return value.to_owned();
    };
    if !matches!(url.scheme(), "http" | "https") {
        return value.to_owned();
    }
    let _ = url.set_username("");
    let _ = url.set_password(None);
    url.to_string()
}

fn short_commit(value: &str) -> &str {
    value.get(..12).unwrap_or(value)
}

fn clean(value: Option<&str>) -> Option<&str> {
    value.map(str::trim).filter(|value| !value.is_empty())
}

fn clean_env(name: &str) -> Option<String> {
    std::env::var(name).ok().and_then(|value| clean(Some(&value)).map(str::to_owned))
}

#[cfg(test)]
mod tests {
    use super::{package_identity, sanitize_repository, short_commit};

    #[test]
    fn shortens_full_commit_hashes() {
        assert_eq!(short_commit("abcdef1234567890"), "abcdef123456");
        assert_eq!(short_commit("abcdef1"), "abcdef1");
    }

    #[test]
    fn strips_http_credentials_from_repository_urls() {
        assert_eq!(
            sanitize_repository("https://user:secret@example.com/acme/web.git"),
            "https://example.com/acme/web.git"
        );
    }

    #[test]
    fn reads_package_identity() {
        let path =
            std::env::temp_dir().join(format!("ashkar-package-{}.json", uuid::Uuid::new_v4()));
        std::fs::write(&path, br#"{"name":"web","version":"1.2.3"}"#).unwrap();
        assert_eq!(package_identity(&path).unwrap(), Some(("web".to_owned(), "1.2.3".to_owned())));
        std::fs::remove_file(path).unwrap();
    }
}
