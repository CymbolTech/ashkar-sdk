use anyhow::Result;
use uuid::Uuid;

use crate::api::ApiClient;

use super::context;

pub(crate) async fn list(api: &ApiClient, project: Option<Uuid>) -> Result<()> {
    let project_id = context::project_id(project)?;
    let tokens = api.project_tokens(project_id).await?;
    if tokens.is_empty() {
        println!("No CI tokens exist for this project.");
        return Ok(());
    }
    for token in tokens {
        let state = if token.revoked_at.is_some() { "revoked" } else { "active" };
        let used =
            token.last_used_at.map(|value| value.to_string()).unwrap_or_else(|| "never".to_owned());
        println!(
            "{}  {:<10}  {}…  {}  expires={}  last-used={}",
            token.id,
            state,
            token.token_prefix,
            token.name,
            token.expires_at.map(|value| value.to_string()).unwrap_or_else(|| "never".to_owned()),
            used
        );
    }
    Ok(())
}

pub(crate) async fn create(
    api: &ApiClient,
    project: Option<Uuid>,
    name: &str,
    expires_in_days: i32,
) -> Result<()> {
    let project_id = context::project_id(project)?;
    let (credential, token) =
        api.create_project_token(project_id, name.trim(), expires_in_days).await?;
    println!("✓ Created CI token {}", credential.name);
    println!("\n{token}\n");
    println!("Copy it now. Ashkar will not show this token again.");
    println!("Set it in CI as ASHKAR_AUTH_TOKEN.");
    println!("Scopes: {}", credential.scopes.join(", "));
    Ok(())
}

pub(crate) async fn revoke(api: &ApiClient, project: Option<Uuid>, token_id: Uuid) -> Result<()> {
    let project_id = context::project_id(project)?;
    api.revoke_project_token(project_id, token_id).await?;
    println!("✓ Revoked CI token {token_id}");
    Ok(())
}
