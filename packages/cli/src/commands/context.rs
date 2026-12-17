use std::path::Path;

use anyhow::{bail, Context, Result};
use uuid::Uuid;

use crate::config;

pub(crate) fn project_id(explicit: Option<Uuid>) -> Result<Uuid> {
    if let Some(project_id) = explicit {
        return Ok(project_id);
    }
    if let Ok(value) = std::env::var("ASHKAR_PROJECT") {
        return value.trim().parse::<Uuid>().with_context(|| {
            "ASHKAR_PROJECT must be a project UUID (find it with `ashkar projects list`)"
        });
    }
    let repository = std::env::current_dir()?;
    if let Some((_, linked)) = config::find_project_config(Path::new(&repository))? {
        return Ok(linked.project.id);
    }
    bail!("no project selected; link this repository or set ASHKAR_PROJECT to a project UUID")
}
