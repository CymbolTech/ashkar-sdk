use std::{process::Command, time::Instant};

use anyhow::{bail, Result};

use crate::{
    api::{ApiClient, DeviceTokenPoll},
    config::{self, Credentials},
};

pub(crate) async fn login(
    api: &ApiClient,
    api_url: &str,
    dashboard_url: &str,
    no_open: bool,
) -> Result<()> {
    if let Ok(user) = api.me().await {
        println!("Already signed in as {} <{}>.", user.display_name, user.email);
        return Ok(());
    }

    let client_name = std::env::var("HOSTNAME")
        .ok()
        .filter(|value| !value.trim().is_empty())
        .map_or_else(|| "Ashkar CLI".to_owned(), |hostname| format!("Ashkar CLI on {hostname}"));
    let authorization = api.start_device_authorization(&client_name).await?;
    let approval_url =
        format!("{}/device?code={}", dashboard_url.trim_end_matches('/'), authorization.user_code);

    println!("\nAuthorize this CLI in your browser:\n");
    println!("  Code: {}", authorization.user_code);
    println!("  URL:  {approval_url}\n");
    if !no_open && !open_browser(&approval_url) {
        println!("Could not open a browser automatically. Open the URL above manually.");
    }
    println!("Waiting for approval…");

    let started = Instant::now();
    let expires_after = std::time::Duration::from_secs(authorization.expires_in);
    let mut interval = authorization.interval.max(1);
    loop {
        if started.elapsed() >= expires_after {
            bail!("device authorization expired; run `ashkar login` again");
        }
        match api.poll_device_token(&authorization.device_code).await? {
            DeviceTokenPoll::Pending { interval: next_interval } => {
                interval = next_interval.max(interval).max(1);
                tokio::time::sleep(std::time::Duration::from_secs(interval)).await;
            }
            DeviceTokenPoll::Authorized { token, user } => {
                config::write_credentials(&Credentials {
                    api_url: api_url.trim_end_matches('/').to_owned(),
                    dashboard_url: dashboard_url.trim_end_matches('/').to_owned(),
                    token,
                    user_email: user.email.clone(),
                    user_name: user.display_name.clone(),
                })?;
                println!("\n✓ Signed in as {} <{}>", user.display_name, user.email);
                println!("✓ Credential stored outside the repository");
                return Ok(());
            }
        }
    }
}

pub(crate) async fn logout(api: &ApiClient, credentials: Option<&Credentials>) -> Result<()> {
    if credentials.is_some() {
        if let Err(error) = api.logout().await {
            eprintln!("warning: the remote token could not be revoked: {error}");
        }
    }
    if config::remove_credentials()? {
        println!("✓ Signed out and removed the local CLI credential");
    } else {
        println!("No local CLI credential was found.");
    }
    Ok(())
}

fn open_browser(url: &str) -> bool {
    #[cfg(target_os = "linux")]
    let result = Command::new("xdg-open").arg(url).spawn();
    #[cfg(target_os = "macos")]
    let result = Command::new("open").arg(url).spawn();
    #[cfg(target_os = "windows")]
    let result = Command::new("cmd").args(["/C", "start", url]).spawn();
    #[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
    let result: std::io::Result<std::process::Child> =
        Err(std::io::Error::new(std::io::ErrorKind::Unsupported, "browser opening is unsupported"));
    result.is_ok()
}
