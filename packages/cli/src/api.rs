use std::{fmt, future::Future, time::Duration};

use anyhow::{bail, Context, Result};
use reqwest::{multipart, StatusCode};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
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

/// Upper bound for one artifact upload request. The client-wide 30 second timeout is too short for
/// a batch of up to ~32 MiB on a slow CI runner.
const UPLOAD_TIMEOUT: Duration = Duration::from_secs(300);
/// Total attempts (first try plus retries) for a request that failed transiently.
pub(crate) const MAX_ATTEMPTS: u32 = 3;

/// A non-success HTTP response from Ashkar. Kept as a typed error so callers can decide whether a
/// failure is worth retrying.
#[derive(Debug)]
pub(crate) struct ApiStatusError {
    pub(crate) status: StatusCode,
    message: String,
}

impl fmt::Display for ApiStatusError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "Ashkar API returned {}: {}", self.status, self.message)
    }
}

impl std::error::Error for ApiStatusError {}

/// One entry of a source map check request.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SourceMapChecksum<'a> {
    pub(crate) minified_url: &'a str,
    /// Lowercase hex SHA-256 of the raw `.map` bytes.
    pub(crate) checksum: &'a str,
}

/// Which source maps the server still needs for a release.
#[derive(Debug, Default, Deserialize)]
pub(crate) struct SourceMapCheck {
    /// `minifiedUrl` values, exactly as sent, that must still be uploaded.
    pub(crate) missing: Vec<String>,
    /// Already stored for this release with the same checksum.
    #[serde(default)]
    pub(crate) present: usize,
    /// Copied by the server from an earlier release of the project.
    #[serde(default)]
    pub(crate) reused: usize,
}

/// A source map ready to be sent.
pub(crate) struct SourceMapFile {
    pub(crate) minified_url: String,
    pub(crate) file_name: String,
    pub(crate) bytes: Vec<u8>,
}

#[derive(Debug, Deserialize)]
struct SourceMapBatchResponse {
    uploaded: usize,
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

    /// Asks which source maps of a release still need uploading. Returns `None` when the server
    /// predates the check endpoint (404/405), in which case every map has to be uploaded.
    pub(crate) async fn check_source_maps(
        &self,
        project_id: Uuid,
        release: &str,
        artifacts: &[SourceMapChecksum<'_>],
    ) -> Result<Option<SourceMapCheck>> {
        let response = self
            .authorized(
                self.http
                    .post(self.url(&format!("/api/v1/projects/{project_id}/source-maps/check")))
                    .json(&json!({ "release": release, "artifacts": artifacts })),
            )?
            .send()
            .await?;
        if is_unsupported_endpoint(response.status()) {
            return Ok(None);
        }
        decode(response).await.map(Some)
    }

    /// Uploads several source maps in one atomic request and returns how many the server stored.
    /// Returns `None` when the server predates the batch endpoint (404/405).
    pub(crate) async fn upload_source_map_batch(
        &self,
        project_id: Uuid,
        release: &str,
        files: Vec<SourceMapFile>,
    ) -> Result<Option<usize>> {
        // The server pairs the i-th `minifiedUrl` field with the i-th `file` part, so each URL is
        // written immediately before its file. `multipart::Form` keeps insertion order.
        let mut form = multipart::Form::new().text("release", release.to_owned());
        for SourceMapFile { minified_url, file_name, bytes } in files {
            form =
                form.text("minifiedUrl", minified_url).part("file", file_part(file_name, bytes)?);
        }
        let response = self
            .authorized(
                self.http
                    .post(self.url(&format!("/api/v1/projects/{project_id}/source-maps/batch")))
                    .timeout(UPLOAD_TIMEOUT)
                    .multipart(form),
            )?
            .send()
            .await?;
        if is_unsupported_endpoint(response.status()) {
            return Ok(None);
        }
        Ok(Some(decode::<SourceMapBatchResponse>(response).await?.uploaded))
    }

    /// Uploads one source map through the single-file endpoint every Ashkar server supports.
    pub(crate) async fn upload_source_map(
        &self,
        project_id: Uuid,
        release: &str,
        file: SourceMapFile,
    ) -> Result<()> {
        let SourceMapFile { minified_url, file_name, bytes } = file;
        let form = multipart::Form::new()
            .text("release", release.to_owned())
            .text("minifiedUrl", minified_url)
            .part("file", file_part(file_name, bytes)?);
        let response = self.authorized(
            self.http
                .post(self.url(&format!("/api/v1/projects/{project_id}/source-maps")))
                .timeout(UPLOAD_TIMEOUT)
                .multipart(form),
        )?;
        decode::<serde_json::Value>(response.send().await?).await.map(|_| ())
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
    Err(ApiStatusError { status, message }.into())
}

fn file_part(file_name: String, bytes: Vec<u8>) -> Result<multipart::Part> {
    Ok(multipart::Part::bytes(bytes).file_name(file_name).mime_str("application/json")?)
}

/// Older self-hosted servers answer 404 or 405 for endpoints they do not have.
fn is_unsupported_endpoint(status: StatusCode) -> bool {
    matches!(status, StatusCode::NOT_FOUND | StatusCode::METHOD_NOT_ALLOWED)
}

/// Runs `operation` up to [`MAX_ATTEMPTS`] times, waiting 2 s and then 4 s between attempts, as long
/// as the failure is transient (see [`is_retryable`]). `label` names the request in CI logs.
pub(crate) async fn with_retries<T, F, Fut>(label: &str, mut operation: F) -> Result<T>
where
    F: FnMut() -> Fut,
    Fut: Future<Output = Result<T>>,
{
    let mut attempt = 1;
    loop {
        match operation().await {
            Ok(value) => return Ok(value),
            Err(error) if attempt < MAX_ATTEMPTS && is_retryable(&error) => {
                let delay = retry_delay(attempt);
                let reason: String = format!("{error:#}").chars().take(200).collect();
                eprintln!(
                    "  ! {label} failed ({reason}); retrying in {}s (attempt {}/{MAX_ATTEMPTS})",
                    delay.as_secs(),
                    attempt + 1
                );
                tokio::time::sleep(delay).await;
                attempt += 1;
            }
            Err(error) => return Err(error),
        }
    }
}

fn retry_delay(attempt: u32) -> Duration {
    Duration::from_secs(2u64.saturating_pow(attempt))
}

/// Connection failures, timeouts, 429 and 5xx are worth another attempt. Any other 4xx means the
/// request itself is wrong (bad token, missing scope, invalid map) and retrying cannot help.
pub(crate) fn is_retryable(error: &anyhow::Error) -> bool {
    error.chain().any(|cause| {
        if let Some(api) = cause.downcast_ref::<ApiStatusError>() {
            return is_retryable_status(api.status);
        }
        if let Some(http) = cause.downcast_ref::<reqwest::Error>() {
            return http.is_connect() || http.is_timeout() || http.is_request() || http.is_body();
        }
        false
    })
}

fn is_retryable_status(status: StatusCode) -> bool {
    status == StatusCode::TOO_MANY_REQUESTS || status.is_server_error()
}

fn now_millis() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| i64::try_from(duration.as_millis()).unwrap_or(i64::MAX))
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use reqwest::StatusCode;

    use super::{is_retryable, retry_delay, ApiStatusError};

    fn status_error(status: StatusCode) -> anyhow::Error {
        ApiStatusError { status, message: "test".to_owned() }.into()
    }

    #[test]
    fn retries_rate_limits_and_server_errors_only() {
        for status in [
            StatusCode::TOO_MANY_REQUESTS,
            StatusCode::INTERNAL_SERVER_ERROR,
            StatusCode::BAD_GATEWAY,
            StatusCode::SERVICE_UNAVAILABLE,
            StatusCode::GATEWAY_TIMEOUT,
        ] {
            assert!(is_retryable(&status_error(status)), "{status} should be retried");
        }
        for status in [
            StatusCode::BAD_REQUEST,
            StatusCode::UNAUTHORIZED,
            StatusCode::FORBIDDEN,
            StatusCode::NOT_FOUND,
            StatusCode::PAYLOAD_TOO_LARGE,
            StatusCode::UNPROCESSABLE_ENTITY,
        ] {
            assert!(!is_retryable(&status_error(status)), "{status} must not be retried");
        }
    }

    #[test]
    fn looks_through_added_context() {
        let error = status_error(StatusCode::BAD_GATEWAY).context("batch 2/5");
        assert!(is_retryable(&error));
        assert!(!is_retryable(&anyhow::anyhow!("not valid JSON")));
    }

    #[test]
    fn keeps_the_existing_error_message() {
        assert_eq!(
            status_error(StatusCode::FORBIDDEN).to_string(),
            "Ashkar API returned 403 Forbidden: test"
        );
    }

    #[test]
    fn backs_off_between_attempts() {
        assert_eq!(retry_delay(1).as_secs(), 2);
        assert_eq!(retry_delay(2).as_secs(), 4);
    }

    #[tokio::test]
    async fn retries_connection_failures() {
        // Bind and drop a listener so the port is known to be closed.
        let port = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
        let error = reqwest::Client::new()
            .get(format!("http://127.0.0.1:{port}/"))
            .send()
            .await
            .expect_err("nothing listens on the port");
        assert!(is_retryable(&anyhow::Error::from(error)));
    }
}
