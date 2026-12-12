//! Opt-in local timings. Never record titles, paths, URLs, hashes or account data.
use std::{io::Write, sync::OnceLock, time::Instant};

pub fn enabled() -> bool {
    static ENABLED: OnceLock<bool> = OnceLock::new();
    *ENABLED.get_or_init(|| std::env::var("TANDEM_TIMINGS").as_deref() == Ok("1"))
}

pub fn mark(stage: &str) {
    if !enabled() {
        return;
    }
    static START: OnceLock<Instant> = OnceLock::new();
    let elapsed = START.get_or_init(Instant::now).elapsed().as_millis();
    let path = std::env::temp_dir().join(format!("tandem-timings-{}.log", std::process::id()));
    if let Ok(mut log) = std::fs::OpenOptions::new().create(true).append(true).open(path) {
        let _ = log.write_all(format!("{elapsed} {stage}\n").as_bytes());
    }
}

#[tauri::command]
pub fn timing_mark(stage: String) -> bool {
    if !enabled() {
        return false;
    }
    match stage.as_str() {
        "frontend" | "fonts-ready" | "discover" | "detail" | "sources-open" | "sources-ready"
        | "source-chosen" | "magnet-built" | "magnet-built-1" | "magnet-built-2" | "subtitles-ready" | "video-load" => mark(&stage),
        _ => return false,
    }
    true
}
