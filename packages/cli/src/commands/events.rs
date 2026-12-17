use anyhow::{Context, Result};

use crate::{api::ApiClient, config};

pub(crate) async fn send_test(
    api: &ApiClient,
    release: Option<&str>,
    environment: &str,
) -> Result<()> {
    let directory = std::env::current_dir()?;
    let (_, linked) = config::find_project_config(&directory)?
        .context("this repository is not linked; run `ashkar init` or `ashkar projects link`")?;
    let project = api.project(linked.project.id).await?;
    let event = api.send_test_event(&project, release, environment.trim()).await?;
    println!("✓ Test event received: {}", event.event_id);
    println!("  Issue: {}", event.issue_id);
    Ok(())
}
