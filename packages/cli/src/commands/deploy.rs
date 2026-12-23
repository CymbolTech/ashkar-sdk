use std::path::Path;

use anyhow::{bail, Context, Result};
use tokio::process::Command;
use uuid::Uuid;

use crate::api::ApiClient;

use super::{context, releases, source_maps};

pub(crate) struct Options<'a> {
    pub(crate) project: Option<Uuid>,
    pub(crate) release: Option<&'a str>,
    pub(crate) commit: Option<&'a str>,
    pub(crate) repository: Option<&'a str>,
    pub(crate) environment: Option<&'a str>,
    pub(crate) build_path: &'a Path,
    pub(crate) url_prefix: &'a str,
    pub(crate) skip_source_maps: bool,
    pub(crate) delete_after_upload: bool,
    pub(crate) command: &'a [String],
}

pub(crate) async fn run(api: &ApiClient, options: Options<'_>) -> Result<()> {
    let project_id = context::project_id(options.project)?;
    let metadata =
        releases::detect(options.release, options.commit, options.repository, options.environment)?;
    let release = api
        .create_release(
            project_id,
            &metadata.name,
            metadata.commit_sha.as_deref(),
            metadata.repository.as_deref(),
            Some(&metadata.environment),
        )
        .await?;
    println!("✓ Opened deploy marker {} ({})", release.name, release.status);
    println!("→ Running {}", options.command.join(" "));

    let (program, arguments) =
        options.command.split_first().context("a build command is required after `--`")?;
    let status = Command::new(program)
        .args(arguments)
        .env("ASHKAR_RELEASE", &metadata.name)
        .env("ASHKAR_ENVIRONMENT", &metadata.environment)
        .env("VITE_ASHKAR_RELEASE", &metadata.name)
        .env("VITE_ASHKAR_ENVIRONMENT", &metadata.environment)
        .status()
        .await
        .with_context(|| format!("could not start build command `{program}`"))?;
    if !status.success() {
        bail!("build command failed with {status}; release {} remains open", metadata.name);
    }
    println!("✓ Build completed");

    if !options.skip_source_maps {
        let report = source_maps::upload(
            api,
            options.build_path,
            Some(project_id),
            &metadata.name,
            options.url_prefix,
            false,
            source_maps::DEFAULT_CONCURRENCY,
        )
        .await
        .with_context(|| {
            format!("source map upload failed; release {} remains open", metadata.name)
        })?;
        if options.delete_after_upload {
            source_maps::delete_uploaded_files(&report)?;
            println!(
                "✓ Removed {} uploaded .map file(s) from the build output",
                report.files.len()
            );
        }
    }

    api.finalize_release(project_id, &metadata.name).await?;
    println!("✓ Finalized deploy marker {}", metadata.name);
    Ok(())
}
