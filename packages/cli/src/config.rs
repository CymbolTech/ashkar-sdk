use std::{
    fs::{self, OpenOptions},
    io::Write,
    path::{Path, PathBuf},
};

use anyhow::{bail, Context, Result};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::api::Project;

pub(crate) const PROJECT_CONFIG_FILE: &str = "ashkar.toml";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Credentials {
    pub(crate) api_url: String,
    pub(crate) dashboard_url: String,
    pub(crate) token: String,
    pub(crate) user_email: String,
    pub(crate) user_name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(crate) struct ProjectConfig {
    pub(crate) version: u8,
    pub(crate) api_url: String,
    pub(crate) dashboard_url: String,
    pub(crate) project: LinkedProject,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(crate) struct LinkedProject {
    pub(crate) id: Uuid,
    pub(crate) organization_id: Uuid,
    pub(crate) name: String,
    pub(crate) slug: String,
    pub(crate) public_key: String,
    pub(crate) platform: String,
}

impl ProjectConfig {
    pub(crate) fn from_project(api_url: &str, dashboard_url: &str, project: &Project) -> Self {
        Self {
            version: 1,
            api_url: api_url.trim_end_matches('/').to_owned(),
            dashboard_url: dashboard_url.trim_end_matches('/').to_owned(),
            project: LinkedProject {
                id: project.id,
                organization_id: project.organization_id,
                name: project.name.clone(),
                slug: project.slug.clone(),
                public_key: project.public_key.clone(),
                platform: project.platform.clone(),
            },
        }
    }
}

pub(crate) fn credentials_path() -> Result<PathBuf> {
    let directory = if let Some(path) = std::env::var_os("ASHKAR_CONFIG_DIR") {
        PathBuf::from(path)
    } else if let Some(path) = std::env::var_os("XDG_CONFIG_HOME") {
        PathBuf::from(path).join("ashkar")
    } else if let Some(path) = std::env::var_os("HOME") {
        PathBuf::from(path).join(".config/ashkar")
    } else if let Some(path) = std::env::var_os("APPDATA") {
        PathBuf::from(path).join("Ashkar")
    } else {
        bail!("could not determine the user config directory; set ASHKAR_CONFIG_DIR")
    };
    Ok(directory.join("credentials.json"))
}

pub(crate) fn read_credentials() -> Result<Option<Credentials>> {
    let path = credentials_path()?;
    if !path.exists() {
        return Ok(None);
    }
    let bytes = fs::read(&path)
        .with_context(|| format!("could not read credentials at {}", path.display()))?;
    serde_json::from_slice(&bytes)
        .with_context(|| format!("credentials at {} are invalid", path.display()))
        .map(Some)
}

pub(crate) fn write_credentials(credentials: &Credentials) -> Result<()> {
    let path = credentials_path()?;
    let parent = path.parent().context("credentials path has no parent directory")?;
    fs::create_dir_all(parent).with_context(|| format!("could not create {}", parent.display()))?;
    set_directory_permissions(parent)?;
    atomic_write(&path, &serde_json::to_vec_pretty(credentials)?, true)
}

pub(crate) fn remove_credentials() -> Result<bool> {
    let path = credentials_path()?;
    if !path.exists() {
        return Ok(false);
    }
    fs::remove_file(&path)
        .with_context(|| format!("could not remove credentials at {}", path.display()))?;
    Ok(true)
}

pub(crate) fn find_project_config(start: &Path) -> Result<Option<(PathBuf, ProjectConfig)>> {
    let mut directory = start.canonicalize().unwrap_or_else(|_| start.to_path_buf());
    loop {
        let path = directory.join(PROJECT_CONFIG_FILE);
        if path.exists() {
            let value = fs::read_to_string(&path)
                .with_context(|| format!("could not read {}", path.display()))?;
            let config = toml::from_str(&value)
                .with_context(|| format!("{} is not a valid Ashkar config", path.display()))?;
            return Ok(Some((path, config)));
        }
        if !directory.pop() {
            return Ok(None);
        }
    }
}

pub(crate) fn write_project_config(
    directory: &Path,
    config: &ProjectConfig,
    force: bool,
) -> Result<PathBuf> {
    let path = directory.join(PROJECT_CONFIG_FILE);
    let encoded = toml::to_string_pretty(config)?;
    if path.exists() {
        let current = fs::read_to_string(&path)?;
        if current == encoded {
            return Ok(path);
        }
        let recognized = toml::from_str::<ProjectConfig>(&current).is_ok();
        if !recognized || !force {
            bail!(
                "{} already exists; pass --force to replace a recognized Ashkar config",
                path.display()
            );
        }
    }
    atomic_write(&path, encoded.as_bytes(), false)?;
    Ok(path)
}

fn atomic_write(path: &Path, bytes: &[u8], secret: bool) -> Result<()> {
    let temporary = path.with_extension("tmp");
    let mut options = OpenOptions::new();
    options.create(true).truncate(true).write(true);
    #[cfg(unix)]
    if secret {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options
        .open(&temporary)
        .with_context(|| format!("could not write {}", temporary.display()))?;
    file.write_all(bytes)?;
    file.sync_all()?;
    if secret {
        set_secret_permissions(&temporary)?;
    }
    fs::rename(&temporary, path)
        .with_context(|| format!("could not replace {}", path.display()))?;
    Ok(())
}

#[cfg(unix)]
fn set_secret_permissions(path: &Path) -> Result<()> {
    use std::os::unix::fs::PermissionsExt;
    fs::set_permissions(path, fs::Permissions::from_mode(0o600))?;
    Ok(())
}

#[cfg(not(unix))]
fn set_secret_permissions(_path: &Path) -> Result<()> {
    Ok(())
}

#[cfg(unix)]
fn set_directory_permissions(path: &Path) -> Result<()> {
    use std::os::unix::fs::PermissionsExt;
    fs::set_permissions(path, fs::Permissions::from_mode(0o700))?;
    Ok(())
}

#[cfg(not(unix))]
fn set_directory_permissions(_path: &Path) -> Result<()> {
    Ok(())
}
