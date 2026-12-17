use std::path::Path;

use anyhow::Result;
use uuid::Uuid;

use crate::{
    api::ApiClient,
    cli::Platform,
    config::{write_project_config, ProjectConfig},
};

pub(crate) async fn list(api: &ApiClient) -> Result<()> {
    let organizations = api.organizations().await?;
    if organizations.is_empty() {
        println!("No organizations are available for this account.");
        return Ok(());
    }
    for organization in organizations {
        println!("\n{}  {}  [{}]", organization.name, organization.slug, organization.role);
        let projects = api.projects(organization.id).await?;
        if projects.is_empty() {
            println!("  — no projects");
        }
        for project in projects {
            println!(
                "  {}  {:<10}  {}  {}",
                project.id, project.platform, project.name, project.slug
            );
        }
    }
    Ok(())
}

pub(crate) async fn create(
    api: &ApiClient,
    organization_id: Uuid,
    name: &str,
    platform: Platform,
) -> Result<()> {
    let project = api.create_project(organization_id, name.trim(), platform.as_str()).await?;
    println!("✓ Created {} ({})", project.name, project.id);
    println!("  Platform: {}", project.platform);
    println!("  Slug:     {}", project.slug);
    Ok(())
}

pub(crate) async fn link(
    api: &ApiClient,
    project_id: Uuid,
    api_url: &str,
    dashboard_url: &str,
    force: bool,
) -> Result<()> {
    let project = api.project(project_id).await?;
    let directory = std::env::current_dir()?;
    let config = ProjectConfig::from_project(api_url, dashboard_url, &project);
    let path = write_project_config(Path::new(&directory), &config, force)?;
    println!("✓ Linked {} to {}", project.name, path.display());
    println!("  No credential was written to the repository.");
    Ok(())
}
