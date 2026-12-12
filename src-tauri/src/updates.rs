//! Keep the installer out of the webview and off disk until explicitly
//! accepted. Dropping the request releases its connection and partial bytes.
use std::{sync::Mutex, time::{Duration, Instant}};
use tauri::{AppHandle, State, ipc::Channel};
use tauri_plugin_updater::{Update, UpdaterExt};
use tokio::sync::oneshot;

const FEED: &str = "https://tandem.axolet.com/desktop/latest.json";
const MAX_INSTALLER: usize = 250 * 1024 * 1024;
type Package = (Update, Vec<u8>);

#[derive(Default)]
pub struct Updates(Mutex<Pending>);

#[derive(Default)]
struct Pending {
    request: u32,
    cancel: Option<oneshot::Sender<()>>,
    ready: Option<Package>,
}

#[derive(serde::Serialize)]
pub struct Progress {
    version: String,
    received: usize,
    total: Option<u64>,
    verifying: bool,
}

async fn fetch(
    client: &reqwest::Client, url: &str, limit: usize, timeout: u64,
    mut progress: impl FnMut(usize, Option<u64>),
) -> Result<Vec<u8>, ()> {
    let mut response = client.get(url).header("Cache-Control", "no-cache")
        .timeout(Duration::from_secs(timeout)).send().await.map_err(|_| ())?;
    let total = response.content_length();
    if response.status() != reqwest::StatusCode::OK || total.is_some_and(|n| n > limit as u64) {
        return Err(());
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| ())? {
        if chunk.len() > limit - bytes.len() { return Err(()); }
        bytes.extend_from_slice(&chunk);
        progress(bytes.len(), total);
    }
    if bytes.is_empty() || total.is_some_and(|n| n != bytes.len() as u64) {
        return Err(());
    }
    Ok(bytes)
}

async fn prepare(
    app: AppHandle, skip: Option<String>, progress: Channel<Progress>,
) -> Result<Option<Package>, ()> {
    let client = reqwest::Client::builder().redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(8)).build().map_err(|_| ())?;
    // Exercise the real plugin version comparator in CI without touching the live feed.
    let json = if cfg!(debug_assertions) && std::env::var_os("TAURI_WEBVIEW_AUTOMATION").is_some() {
        serde_json::json!({"version":"0.0.0","platforms":{}})
    } else {
        let body = fetch(&client, FEED, 64 * 1024, 15, |_, _| {}).await?;
        serde_json::from_slice(&body).map_err(|_| ())?
    };
    // restore_update applies Tauri's platform/semver checks and mandates a
    // version-bound signature, even if a manifest is replayed or modified.
    let updater = app.updater().map_err(|_| ())?;
    let Some(update) = updater.restore_update(json).map_err(|_| ())? else { return Ok(None) };
    if skip.as_ref() == Some(&update.version) { return Ok(None); }
    let expected = format!("https://tandem.axolet.com/desktop/Tandem_{}_x64-setup.exe", update.version);
    if update.download_url.as_str() != expected || update.signature.is_empty() { return Err(()); }

    let report = |received, total, verifying| {
        let _ = progress.send(Progress { version: update.version.clone(), received, total, verifying });
    };
    report(0, None, false);
    let mut last = Instant::now();
    let bytes = fetch(&client, &expected, MAX_INSTALLER, 300, |received, total| {
        if last.elapsed() >= Duration::from_millis(100) {
            report(received, total, false);
            last = Instant::now();
        }
    }).await?;
    report(bytes.len(), Some(bytes.len() as u64), true);
    tauri::async_runtime::spawn_blocking(move || {
        update.verify(&bytes).map_err(|_| ())?;
        Ok(Some((update, bytes)))
    }).await.map_err(|_| ())?
}

#[tauri::command]
pub async fn update_prepare(
    app: AppHandle, state: State<'_, Updates>, request: u32,
    skip: Option<String>, progress: Channel<Progress>,
) -> Result<Option<String>, ()> {
    let (cancel, stopped) = oneshot::channel();
    {
        let mut pending = state.0.lock().map_err(|_| ())?;
        *pending = Pending { request, cancel: Some(cancel), ready: None };
    }
    let result = tokio::select! {
        _ = stopped => return Err(()),
        result = prepare(app, skip, progress) => result,
    };
    let mut pending = state.0.lock().map_err(|_| ())?;
    if pending.request != request || pending.cancel.take().is_none() { return Err(()); }
    pending.ready = result?;
    Ok(pending.ready.as_ref().map(|(update, _)| update.version.clone()))
}

#[tauri::command]
pub fn update_discard(state: State<'_, Updates>, request: u32) -> Result<(), ()> {
    let mut pending = state.0.lock().map_err(|_| ())?;
    if pending.request == request { *pending = Pending::default(); }
    Ok(())
}

#[tauri::command]
pub async fn update_install(state: State<'_, Updates>, request: u32) -> Result<(), ()> {
    let (update, bytes) = {
        let mut pending = state.0.lock().map_err(|_| ())?;
        if pending.request != request { return Err(()); }
        pending.ready.take().ok_or(())?
    };
    // Tauri verifies the exact bytes again before launching per-user NSIS
    // with /S /R. A failed launch returns an error to the running window.
    tauri::async_runtime::spawn_blocking(move || update.install(bytes).map_err(|_| ()))
        .await.map_err(|_| ())?
}
