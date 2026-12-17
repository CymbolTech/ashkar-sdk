use std::path::Path;

use anyhow::{bail, Context, Result};
use reqwest::{multipart, StatusCode};
use serde::{de::DeserializeOwned, Deserialize};
use serde_json::json;
use uuid::Uuid;

#[derive(Clone)]
pub(crate) struct ApiClient {
    base_url: String,
    token: Option<String>,
    http: reqwest::Client,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct User {
    pub(crate) id: Uuid,
    pub(crate) email: String,
    pub(crate) display_name: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Organization {
    pub(crate) id: Uuid,
    pub(crate) name: String,
    pub(crate) slug: String,
    pub(crate) role: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Project {
    pub(crate) id: Uuid,
    pub(crate) organization_id: Uuid,
    pub(crate) name: String,
    pub(crate) slug: String,
    pub(crate) public_key: String,
    pub(crate) platform: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DeviceAuthorization {
    pub(crate) device_code: String,
    pub(crate) user_code: String,
    pub(crate) expires_in: u64,
    pub(crate) interval: u64,
}

#[derive(Debug)]
pub(crate) enum DeviceTokenPoll {
    Pending { interval: u64 },
    Authorized { token: String, user: User },
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SourceMapProcessing {
    pub(crate) processed_events: usize,
    pub(crate) resolved_frames: usize,
}

#[derive(Debug, Deserialize)]
pub(crate) struct SourceMapUpload {
    pub(crate) processing: SourceMapProcessing,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CapturedEvent {
    pub(crate) event_id: Uuid,
    pub(crate) issue_id: Uuid,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Release {
    pub(crate) name: String,
    pub(crate) status: String,
    pub(crate) commit_sha: Option<String>,
    pub(crate) environment: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProjectToken {
    pub(crate) id: Uuid,
    pub(crate) name: String,
    pub(crate) token_prefix: String,
    pub(crate) scopes: Vec<String>,
    pub(crate) expires_at: Option<i64>,
    pub(crate) last_used_at: Option<i64>,
    pub(crate) revoked_at: Option<i64>,
}

#[derive(Debug, Deserialize)]
struct DataResponse<T> {
    data: T,
}

#[derive(Debug, Deserialize)]
struct UserResponse {
    user: User,
}

#[derive(Debug, Deserialize)]
struct ProjectResponse {
    project: Project,
}

#[derive(Debug, Deserialize)]
struct DeviceTokenResponse {
    token: String,
    user: User,
}

#[derive(Debug, Deserialize)]
struct ReleaseResponse {
    release: Release,
}

#[derive(Debug, Deserialize)]
struct ProjectTokenResponse {
    token: String,
    credential: ProjectToken,
}

#[derive(Debug, Deserialize)]
struct ApiErrorBody {
    error: Option<String>,
    message: Option<String>,
    interval: Option<u64>,
}

impl ApiClient {
    pub(crate) fn new(base_url: &str, token: Option<&str>) -> Result<Self> {
        let base_url = base_url.trim().trim_end_matches('/');
        if !base_url.starts_with("http://") && !base_url.starts_with("https://") {
            bail!("API URL must start with http:// or https://");
        }
        Ok(Self {
            base_url: base_url.to_owned(),
            token: token.map(str::to_owned),
            http: reqwest::Client::builder().timeout(std::time::Duration::from_secs(30)).build()?,
        })
    }

    pub(crate) async fn health(&self) -> Result<()> {
        let response = self.http.get(self.url("/health")).send().await?;
        decode::<serde_json::Value>(response).await.map(|_| ())
    }

    pub(crate) async fn me(&self) -> Result<User> {
        let response = self.authorized(self.http.get(self.url("/api/v1/auth/me")))?;
        Ok(decode::<UserResponse>(response.send().await?).await?.user)
    }

    pub(crate) async fn start_device_authorization(
        &self,
        client_name: &str,
    ) -> Result<DeviceAuthorization> {
        let response = self
            .http
            .post(self.url("/api/v1/auth/device"))
            .json(&json!({ "clientName": client_name }))
            .send()
            .await?;
        decode(response).await
    }

    pub(crate) async fn poll_device_token(&self, device_code: &str) -> Result<DeviceTokenPoll> {
        let response = self
            .http
            .post(self.url("/api/v1/auth/device/token"))
            .json(&json!({ "deviceCode": device_code }))
            .send()
            .await?;
        if response.status() == StatusCode::ACCEPTED {
            let body = response.json::<ApiErrorBody>().await?;
            return Ok(DeviceTokenPoll::Pending { interval: body.interval.unwrap_or(2) });
        }
        let body = decode::<DeviceTokenResponse>(response).await?;
        Ok(DeviceTokenPoll::Authorized { token: body.token, user: body.user })
    }

    pub(crate) async fn logout(&self) -> Result<()> {
        let response = self.authorized(self.http.post(self.url("/api/v1/auth/logout")))?;
        let response = response.send().await?;
        if response.status().is_success() {
            Ok(())
        } else {
            decode::<serde_json::Value>(response).await.map(|_| ())
        }
    }

    pub(crate) async fn organizations(&self) -> Result<Vec<Organization>> {
        let response = self.authorized(self.http.get(self.url("/api/v1/organizations")))?;
        Ok(decode::<DataResponse<Vec<Organization>>>(response.send().await?).await?.data)
    }

    pub(crate) async fn projects(&self, organization_id: Uuid) -> Result<Vec<Project>> {
        let response = self.authorized(
            self.http.get(self.url(&format!("/api/v1/organizations/{organization_id}/projects"))),
        )?;
        Ok(decode::<DataResponse<Vec<Project>>>(response.send().await?).await?.data)
    }

    pub(crate) async fn project(&self, project_id: Uuid) -> Result<Project> {
        let response =
            self.authorized(self.http.get(self.url(&format!("/api/v1/projects/{project_id}"))))?;
        Ok(decode::<ProjectResponse>(response.send().await?).await?.project)
    }

    pub(crate) async fn create_project(
        &self,
        organization_id: Uuid,
        name: &str,
        platform: &str,
    ) -> Result<Project> {
        let response = self.authorized(
            self.http
                .post(self.url(&format!("/api/v1/organizations/{organization_id}/projects")))
                .json(&json!({ "name": name, "platform": platform })),
        )?;
        Ok(decode::<ProjectResponse>(response.send().await?).await?.project)
    }

    pub(crate) async fn upload_source_map(
        &self,
        project_id: Uuid,
        release: &str,
        minified_url: &str,
        file_path: &Path,
        bytes: Vec<u8>,
    ) -> Result<SourceMapUpload> {
        let file_name = file_path
            .file_name()
            .and_then(|value| value.to_str())
            .unwrap_or("source-map.json")
            .to_owned();
        let file =
            multipart::Part::bytes(bytes).file_name(file_name).mime_str("application/json")?;
        let form = multipart::Form::new()
            .text("release", release.to_owned())
            .text("minifiedUrl", minified_url.to_owned())
            .part("file", file);
        let response = self.authorized(
            self.http
                .post(self.url(&format!("/api/v1/projects/{project_id}/source-maps")))
                .multipart(form),
        )?;
        decode(response.send().await?).await
    }

    pub(crate) async fn create_release(
        &self,
        project_id: Uuid,
        name: &str,
        commit_sha: Option<&str>,
        repository: Option<&str>,
        environment: Option<&str>,
    ) -> Result<Release> {
        let response = self.authorized(
            self.http.post(self.url(&format!("/api/v1/projects/{project_id}/releases"))).json(
                &json!({
                    "name": name,
                    "commitSha": commit_sha,
                    "repository": repository,
                    "environment": environment,
                }),
            ),
        )?;
        Ok(decode::<ReleaseResponse>(response.send().await?).await?.release)
    }

    pub(crate) async fn finalize_release(&self, project_id: Uuid, name: &str) -> Result<Release> {
        let response = self.authorized(
            self.http
                .post(self.url(&format!("/api/v1/projects/{project_id}/releases/finalize")))
                .json(&json!({ "name": name })),
        )?;
        Ok(decode::<ReleaseResponse>(response.send().await?).await?.release)
    }

    pub(crate) async fn project_tokens(&self, project_id: Uuid) -> Result<Vec<ProjectToken>> {
        let response = self.authorized(
            self.http.get(self.url(&format!("/api/v1/projects/{project_id}/ci-tokens"))),
        )?;
        Ok(decode::<DataResponse<Vec<ProjectToken>>>(response.send().await?).await?.data)
    }

    pub(crate) async fn create_project_token(
        &self,
        project_id: Uuid,
        name: &str,
        expires_in_days: i32,
    ) -> Result<(ProjectToken, String)> {
        let response = self.authorized(
            self.http
                .post(self.url(&format!("/api/v1/projects/{project_id}/ci-tokens")))
                .json(&json!({ "name": name, "expiresInDays": expires_in_days })),
        )?;
        let body = decode::<ProjectTokenResponse>(response.send().await?).await?;
        Ok((body.credential, body.token))
    }

    pub(crate) async fn revoke_project_token(
        &self,
        project_id: Uuid,
        token_id: Uuid,
    ) -> Result<()> {
        let response = self
            .authorized(self.http.delete(
                self.url(&format!("/api/v1/projects/{project_id}/ci-tokens/{token_id}")),
            ))?;
        decode::<serde_json::Value>(response.send().await?).await.map(|_| ())
    }

    pub(crate) async fn send_test_event(
        &self,
        project: &Project,
        release: Option<&str>,
        environment: &str,
    ) -> Result<CapturedEvent> {
        let event_id = Uuid::new_v4();
        let payload = json!({
            "schemaVersion": 1,
            "eventId": event_id,
            "timestamp": now_millis(),
            "level": "error",
            "platform": "javascript",
            "environment": environment,
            "release": release,
            "message": "Ashkar CLI setup verification",
            "exception": {
                "kind": "Error",
                "value": "Ashkar CLI setup verification",
                "stacktrace": { "frames": [{
                    "filename": "ashkar-cli-setup.ts",
                    "function": "verifyAshkarSetup",
                    "lineno": 1,
                    "colno": 1,
                    "source": "throw new Error('Ashkar CLI setup verification');"
                }] }
            },
            "tags": { "ashkar.tool": "cli", "ashkar.verification": "true" },
            "contexts": { "cli": { "version": env!("CARGO_PKG_VERSION") } },
            "breadcrumbs": [],
            "user": null,
            "request": null
        });
        let response = self
            .http
            .post(self.url("/api/v1/events"))
            .header("x-ashkar-project-key", &project.public_key)
            .json(&payload)
            .send()
            .await?;
        decode(response).await
    }

    fn url(&self, path: &str) -> String {
        format!("{}{path}", self.base_url)
    }

    fn authorized(&self, request: reqwest::RequestBuilder) -> Result<reqwest::RequestBuilder> {
        let token = self
            .token
            .as_deref()
            .ok_or_else(|| anyhow::anyhow!("not signed in; run `ashkar login` first"))?;
        Ok(request.bearer_auth(token))
    }
}

async fn decode<T: DeserializeOwned>(response: reqwest::Response) -> Result<T> {
    let status = response.status();
    let bytes = response.bytes().await?;
    if status.is_success() {
        return serde_json::from_slice(&bytes)
            .with_context(|| format!("Ashkar returned an invalid {status} response"));
    }
    let error = serde_json::from_slice::<ApiErrorBody>(&bytes).unwrap_or(ApiErrorBody {
        error: None,
        message: None,
        interval: None,
    });
    let message = error
        .message
        .or(error.error)
        .unwrap_or_else(|| String::from_utf8_lossy(&bytes).into_owned());
    bail!("Ashkar API returned {status}: {message}")
}

fn now_millis() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| i64::try_from(duration.as_millis()).unwrap_or(i64::MAX))
        .unwrap_or_default()
}
