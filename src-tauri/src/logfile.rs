//! Error journal: a plain-text file the user can open or copy and send along
//! when something goes wrong. It records app start, failures and Kaiten API
//! errors. It never contains the API token, card titles or card texts.

use tauri::{AppHandle, Manager};
use tauri_plugin_log::{RotationStrategy, Target, TargetKind, TimezoneStrategy};
use tauri_plugin_opener::OpenerExt;

const FILE_STEM: &str = "kaiten-pulse";
const MAX_COPY_BYTES: u64 = 60_000;

pub fn plugin<R: tauri::Runtime>() -> tauri::plugin::TauriPlugin<R> {
    tauri_plugin_log::Builder::new()
        .clear_targets()
        .target(Target::new(TargetKind::LogDir { file_name: Some(FILE_STEM.into()) }))
        .target(Target::new(TargetKind::Stdout))
        .level(log::LevelFilter::Info)
        // 1 MB, plus one previous file: the journal can never grow large
        .max_file_size(1_000_000)
        .rotation_strategy(RotationStrategy::KeepOne)
        .timezone_strategy(TimezoneStrategy::UseLocal)
        .build()
}

/// Call once the logger exists: crashes go to the journal too.
pub fn log_start(app: &AppHandle) {
    log::info!(
        "started: version {}, {} {}",
        app.package_info().version,
        std::env::consts::OS,
        std::env::consts::ARCH
    );
    std::panic::set_hook(Box::new(|info| log::error!("crash: {info}")));
}

fn log_path(app: &AppHandle) -> Result<std::path::PathBuf, String> {
    let dir = app.path().app_log_dir().map_err(|e| e.to_string())?;
    Ok(dir.join(format!("{FILE_STEM}.log")))
}

/// The tail of the journal, for "copy to clipboard".
#[tauri::command]
pub fn read_log(app: AppHandle) -> Result<String, String> {
    use std::io::{Read, Seek, SeekFrom};
    let mut f = std::fs::File::open(log_path(&app)?).map_err(|e| e.to_string())?;
    let len = f.metadata().map_err(|e| e.to_string())?.len();
    f.seek(SeekFrom::Start(len.saturating_sub(MAX_COPY_BYTES))).map_err(|e| e.to_string())?;
    let mut bytes = Vec::new();
    f.read_to_end(&mut bytes).map_err(|e| e.to_string())?;
    let text = String::from_utf8_lossy(&bytes).into_owned();
    // when cut mid-file, drop the partial first line
    Ok(if len > MAX_COPY_BYTES {
        text.split_once('\n').map(|(_, rest)| rest.to_string()).unwrap_or(text)
    } else {
        text
    })
}

/// Show the journal file in Finder / Explorer.
#[tauri::command]
pub fn reveal_log(app: AppHandle) -> Result<(), String> {
    app.opener().reveal_item_in_dir(log_path(&app)?).map_err(|e| e.to_string())
}
