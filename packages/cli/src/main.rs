mod api;
mod cli;
mod commands;
mod config;

#[tokio::main]
async fn main() {
    if let Err(error) = cli::run().await {
        eprintln!("\nerror: {error:#}");
        std::process::exit(1);
    }
}
