use anyhow::{bail, Result};

use crate::{api::ApiClient, config};

pub(crate) async fn run(api: &ApiClient) -> Result<()> {
    let mut failures = 0;
    if api.health().await.is_ok() {
        println!("✓ API is reachable");
    } else {
        println!("✗ API is not reachable");
        failures += 1;
    }
    match api.me().await {
        Ok(user) => println!("✓ Signed in as {} <{}> ({})", user.display_name, user.email, user.id),
        Err(_) => {
            println!("✗ CLI credential is missing, expired, or revoked");
            failures += 1;
        }
    }

    let directory = std::env::current_dir()?;
    match config::find_project_config(&directory)? {
        Some((path, linked)) => {
            println!("✓ Repository config: {}", path.display());
            match api.project(linked.project.id).await {
                Ok(project) => println!("✓ Linked project: {} ({})", project.name, project.id),
                Err(_) => {
                    println!("✗ Linked project is unavailable to this account");
                    failures += 1;
                }
            }
            let ashkar_module = [
                directory.join("src/ashkar.ts"),
                directory.join("src/ashkar.js"),
                directory.join("src/ashkar.tsx"),
                directory.join("src/ashkar.jsx"),
            ]
            .into_iter()
            .find(|path| path.exists());
            if ashkar_module.is_some() {
                println!("✓ Browser SDK initialization module found");
            } else {
                println!("! Browser SDK initialization module was not found in src/");
            }
            let source_maps =
                ["vite.config.ts", "vite.config.js", "vite.config.mts", "vite.config.mjs"]
                    .into_iter()
                    .map(|name| directory.join(name))
                    .find(|path| {
                        std::fs::read_to_string(path)
                            .map(|contents| contents.contains("sourcemap"))
                            .unwrap_or(false)
                    });
            if source_maps.is_some() {
                println!("✓ Production source maps are enabled");
            } else {
                println!("! Source-map configuration was not detected");
            }
        }
        None => {
            println!("✗ No ashkar.toml found in this repository or its parents");
            failures += 1;
        }
    }
    if failures > 0 {
        bail!("doctor found {failures} blocking problem(s)")
    }
    println!("\nAshkar is ready in this repository.");
    Ok(())
}
