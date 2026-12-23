use std::path::PathBuf;

use anyhow::Result;
use clap::{Args, Parser, Subcommand, ValueEnum};
use uuid::Uuid;

use crate::{api::ApiClient, commands, config};

#[derive(Debug, Parser)]
#[command(name = "ashkar", version, about = "Set up and operate Ashkar from your terminal")]
struct Cli {
    /// Ashkar API URL (env ASHKAR_API_URL); defaults to https://console.ashkarhq.ir.
    #[arg(long, global = true)]
    api_url: Option<String>,
    /// Ashkar dashboard URL (env ASHKAR_DASHBOARD_URL); defaults to https://console.ashkarhq.ir.
    #[arg(long, global = true)]
    dashboard_url: Option<String>,
    #[command(subcommand)]
    command: Command,
}

#[derive(Debug, Subcommand)]
enum Command {
    /// Sign in through a short-lived browser device flow.
    Login(LoginArgs),
    /// Revoke the current CLI token and remove it from this machine.
    Logout,
    /// Create, list, or link Ashkar projects.
    Projects(ProjectsArgs),
    /// Detect a web repository and install/configure Ashkar.
    Init(InitArgs),
    /// Check API access and the current repository integration.
    Doctor,
    /// Send controlled test events.
    Events(EventsArgs),
    /// Manage JavaScript source maps.
    Sourcemaps(SourceMapsArgs),
    /// Create and finalize deployable releases.
    Releases(ReleasesArgs),
    /// Manage project-scoped CI credentials.
    Ci(CiArgs),
    /// Build, upload source maps, and finalize a release.
    Deploy(DeployArgs),
}

#[derive(Debug, Args)]
struct LoginArgs {
    /// Print the approval URL without opening a browser.
    #[arg(long)]
    no_open: bool,
}

#[derive(Debug, Args)]
struct ProjectsArgs {
    #[command(subcommand)]
    command: ProjectsCommand,
}

#[derive(Debug, Subcommand)]
enum ProjectsCommand {
    /// List accessible organizations and projects.
    List,
    /// Create a project in an organization.
    Create {
        #[arg(long)]
        organization: Uuid,
        #[arg(long)]
        name: String,
        #[arg(long, value_enum, default_value = "javascript")]
        platform: Platform,
    },
    /// Link the current repository to an existing project.
    Link {
        #[arg(long)]
        project: Uuid,
        #[arg(long)]
        force: bool,
    },
}

#[derive(Debug, Clone, Copy, ValueEnum)]
pub(crate) enum Platform {
    Javascript,
    React,
    Vue,
}

impl Platform {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Javascript => "javascript",
            Self::React => "react",
            Self::Vue => "vue",
        }
    }
}

#[derive(Debug, Clone, Copy, ValueEnum)]
pub(crate) enum Template {
    Vanilla,
    React,
    Vue,
}

#[derive(Debug, Args)]
struct InitArgs {
    /// Use this project instead of prompting or reading ashkar.toml.
    #[arg(long)]
    project: Option<Uuid>,
    /// Scaffold an empty directory with a Vite template.
    #[arg(long, value_enum)]
    template: Option<Template>,
    /// Show the setup plan without changing files or installing packages.
    #[arg(long)]
    dry_run: bool,
    /// Apply the displayed plan without an interactive confirmation.
    #[arg(long, short = 'y')]
    yes: bool,
    /// Configure files without invoking the repository package manager.
    #[arg(long)]
    skip_install: bool,
    /// Replace only Ashkar-generated files when their generated marker is present.
    #[arg(long)]
    force: bool,
    /// Do not send the setup verification event.
    #[arg(long)]
    skip_test: bool,
}

#[derive(Debug, Args)]
struct EventsArgs {
    #[command(subcommand)]
    command: EventsCommand,
}

#[derive(Debug, Subcommand)]
enum EventsCommand {
    /// Send one controlled browser-style error to the linked project.
    SendTest {
        #[arg(long)]
        release: Option<String>,
        #[arg(long)]
        environment: Option<String>,
    },
}

#[derive(Debug, Args)]
struct SourceMapsArgs {
    #[command(subcommand)]
    command: SourceMapsCommand,
}

#[derive(Debug, Subcommand)]
enum SourceMapsCommand {
    /// Discover and upload every .map file in a build directory.
    Upload {
        #[arg(default_value = "dist")]
        path: PathBuf,
        #[arg(long)]
        release: Option<String>,
        /// Override the linked project or ASHKAR_PROJECT.
        #[arg(long)]
        project: Option<Uuid>,
        /// Prefix prepended to the generated file's path relative to the build directory.
        #[arg(long, default_value = "/")]
        url_prefix: String,
        /// List the maps and their URLs without contacting Ashkar.
        #[arg(long)]
        dry_run: bool,
        /// Upload requests to run at the same time (1-16).
        #[arg(long, default_value_t = 4, value_parser = clap::value_parser!(u8).range(1..=16))]
        concurrency: u8,
    },
}

#[derive(Debug, Args)]
struct ReleasesArgs {
    #[command(subcommand)]
    command: ReleasesCommand,
}

#[derive(Debug, Subcommand)]
enum ReleasesCommand {
    /// Create or enrich a release. Re-running it is safe.
    Create {
        #[arg(long)]
        project: Option<Uuid>,
        #[arg(long)]
        release: Option<String>,
        #[arg(long)]
        commit: Option<String>,
        #[arg(long)]
        repository: Option<String>,
        #[arg(long)]
        environment: Option<String>,
    },
    /// Mark an existing release as complete.
    Finalize {
        #[arg(long)]
        project: Option<Uuid>,
        #[arg(long)]
        release: Option<String>,
    },
}

#[derive(Debug, Args)]
struct CiArgs {
    #[command(subcommand)]
    command: CiCommand,
}

#[derive(Debug, Subcommand)]
enum CiCommand {
    /// Manage project-scoped CI tokens.
    Token(CiTokenArgs),
}

#[derive(Debug, Args)]
struct CiTokenArgs {
    #[command(subcommand)]
    command: CiTokenCommand,
}

#[derive(Debug, Subcommand)]
enum CiTokenCommand {
    /// List CI tokens without exposing their secret values.
    List {
        #[arg(long)]
        project: Option<Uuid>,
    },
    /// Create a CI token. Its value is printed once.
    Create {
        #[arg(long)]
        project: Option<Uuid>,
        #[arg(long, default_value = "CI delivery")]
        name: String,
        #[arg(long, default_value_t = 90)]
        expires_in_days: i32,
    },
    /// Revoke a CI token immediately.
    Revoke {
        token_id: Uuid,
        #[arg(long)]
        project: Option<Uuid>,
    },
}

#[derive(Debug, Args)]
struct DeployArgs {
    #[arg(long)]
    project: Option<Uuid>,
    #[arg(long)]
    release: Option<String>,
    #[arg(long)]
    commit: Option<String>,
    #[arg(long)]
    repository: Option<String>,
    #[arg(long)]
    environment: Option<String>,
    #[arg(long, default_value = "dist")]
    dist: PathBuf,
    #[arg(long, default_value = "/")]
    url_prefix: String,
    /// Finalize without looking for source maps.
    #[arg(long)]
    skip_source_maps: bool,
    /// Remove only uploaded .map files from the build output.
    #[arg(long)]
    delete_after_upload: bool,
    /// Build command and arguments, placed after `--`.
    #[arg(required = true, trailing_var_arg = true, allow_hyphen_values = true)]
    command: Vec<String>,
}

/// Hosted Ashkar serves the dashboard and the API (under `/api/`) from one origin. Self-hosted
/// installations pass `--api-url`/`--dashboard-url`, set `ASHKAR_API_URL`/`ASHKAR_DASHBOARD_URL`,
/// or inherit both from `ashkar.toml` and the stored login.
const HOSTED_URL: &str = "https://console.ashkarhq.ir";

pub(crate) async fn run() -> Result<()> {
    let cli = Cli::parse();
    let credentials = config::read_credentials()?;
    let repository_config = std::env::current_dir()
        .ok()
        .and_then(|directory| config::find_project_config(&directory).ok().flatten())
        .map(|(_, config)| config);
    let api_url = cli
        .api_url
        .or_else(|| std::env::var("ASHKAR_API_URL").ok())
        .or_else(|| repository_config.as_ref().map(|value| value.api_url.clone()))
        .or_else(|| credentials.as_ref().map(|value| value.api_url.clone()))
        .unwrap_or_else(|| HOSTED_URL.to_owned());
    let dashboard_url = cli
        .dashboard_url
        .or_else(|| std::env::var("ASHKAR_DASHBOARD_URL").ok())
        .or_else(|| repository_config.as_ref().map(|value| value.dashboard_url.clone()))
        .or_else(|| credentials.as_ref().map(|value| value.dashboard_url.clone()))
        .unwrap_or_else(|| HOSTED_URL.to_owned());
    let token = std::env::var("ASHKAR_AUTH_TOKEN")
        .ok()
        .filter(|value| !value.trim().is_empty())
        .or_else(|| credentials.as_ref().map(|value| value.token.clone()));
    let api = ApiClient::new(&api_url, token.as_deref())?;

    match cli.command {
        Command::Login(args) => {
            commands::auth::login(&api, &api_url, &dashboard_url, args.no_open).await
        }
        Command::Logout => commands::auth::logout(&api, credentials.as_ref()).await,
        Command::Projects(args) => match args.command {
            ProjectsCommand::List => commands::projects::list(&api).await,
            ProjectsCommand::Create { organization, name, platform } => {
                commands::projects::create(&api, organization, &name, platform).await
            }
            ProjectsCommand::Link { project, force } => {
                commands::projects::link(&api, project, &api_url, &dashboard_url, force).await
            }
        },
        Command::Init(args) => {
            commands::init::run(
                &api,
                &api_url,
                &dashboard_url,
                commands::init::Options {
                    project_id: args.project,
                    template: args.template,
                    dry_run: args.dry_run,
                    yes: args.yes,
                    skip_install: args.skip_install,
                    force: args.force,
                    skip_test: args.skip_test,
                },
            )
            .await
        }
        Command::Doctor => commands::doctor::run(&api).await,
        Command::Events(args) => match args.command {
            EventsCommand::SendTest { release, environment } => {
                let release = release.or_else(|| std::env::var("ASHKAR_RELEASE").ok());
                let environment = environment
                    .or_else(|| std::env::var("ASHKAR_ENVIRONMENT").ok())
                    .unwrap_or_else(|| "development".to_owned());
                commands::events::send_test(&api, release.as_deref(), &environment).await
            }
        },
        Command::Sourcemaps(args) => match args.command {
            SourceMapsCommand::Upload {
                path,
                release,
                project,
                url_prefix,
                dry_run,
                concurrency,
            } => {
                let release = commands::releases::release_name(release.as_deref())?;
                commands::source_maps::upload(
                    &api,
                    &path,
                    project,
                    &release,
                    &url_prefix,
                    dry_run,
                    usize::from(concurrency),
                )
                .await
                .map(|_| ())
            }
        },
        Command::Releases(args) => match args.command {
            ReleasesCommand::Create { project, release, commit, repository, environment } => {
                commands::releases::create(
                    &api,
                    project,
                    release.as_deref(),
                    commit.as_deref(),
                    repository.as_deref(),
                    environment.as_deref(),
                )
                .await
                .map(|_| ())
            }
            ReleasesCommand::Finalize { project, release } => {
                commands::releases::finalize(&api, project, release.as_deref()).await.map(|_| ())
            }
        },
        Command::Ci(args) => match args.command {
            CiCommand::Token(args) => match args.command {
                CiTokenCommand::List { project } => commands::ci::list(&api, project).await,
                CiTokenCommand::Create { project, name, expires_in_days } => {
                    commands::ci::create(&api, project, &name, expires_in_days).await
                }
                CiTokenCommand::Revoke { token_id, project } => {
                    commands::ci::revoke(&api, project, token_id).await
                }
            },
        },
        Command::Deploy(args) => {
            commands::deploy::run(
                &api,
                commands::deploy::Options {
                    project: args.project,
                    release: args.release.as_deref(),
                    commit: args.commit.as_deref(),
                    repository: args.repository.as_deref(),
                    environment: args.environment.as_deref(),
                    build_path: &args.dist,
                    url_prefix: &args.url_prefix,
                    skip_source_maps: args.skip_source_maps,
                    delete_after_upload: args.delete_after_upload,
                    command: &args.command,
                },
            )
            .await
        }
    }
}
