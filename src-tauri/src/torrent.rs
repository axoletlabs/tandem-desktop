//! Torrent playback for Tandem desktop.
//!
//! One librqbit [`Session`] owns the downloads, and one read-only HTTP endpoint on
//! `127.0.0.1:<ephemeral>` serves `/torrents/{id}/stream/{file_idx}`. That route answers GET,
//! HEAD and one `Range: bytes=` exactly as a media element needs.
//!
//! The frontend calls `torrent_start` twice per source. The first call resolves metadata and
//! keeps just the descriptor in memory, so the TypeScript `FileSelection` port can pick the file; the
//! second call opens storage for the chosen file and unpauses it. `torrent_status` and
//! `torrent_stop` complete the contract. `torrent_start` therefore takes `fileIdx: number | null`
//! and `id: string | null`.
//!
//! Stream URLs are loopback-only and carry no credentials. Never relay them to a room guest:
//! the relay shares the magnet parameters (info hash and trackers) instead.
//!
//! The "Use my computer" server (`computer.rs`) drives the same four steps for a paired phone
//! through [`engine`], [`open`], [`activate`], [`status`] and [`stop`], which take the runtime
//! rather than a Tauri `State`.

use std::{
    collections::{HashMap, HashSet},
    path::PathBuf,
    sync::Arc,
    time::Duration,
};

use librqbit::{
    AddTorrent, AddTorrentOptions, AddTorrentResponse, DhtSessionConfig, ListenerOptions,
    ListOnlyResponse, Magnet, ManagedTorrent, Session, SessionOptions, TorrentStatsState,
    api::TorrentIdOrHash,
};
use serde::Serialize;
use tauri::{AppHandle, Manager, State};
use tokio::io::{AsyncReadExt, AsyncSeekExt};

/// Mirrors `DHT_ROUTERS` in `src/core/sources/defaultTrackers.ts`.
const DHT_ROUTERS: [&str; 4] = [
    "router.bittorrent.com:6881",
    "dht.transmissionbt.com:6881",
    "router.utorrent.com:6881",
    "dht.libtorrent.org:25401",
];

const METADATA_TIMEOUT: Duration = Duration::from_secs(60);
const PRELOAD_TIMEOUT: Duration = Duration::from_secs(20);
const MAX_WARM_BYTES: usize = 12 * 1024 * 1024;
const INITIALIZE_TIMEOUT: Duration = Duration::from_secs(60);

#[derive(Default)]
pub struct TorrentEngineState {
    runtime: tokio::sync::Mutex<Option<Arc<TorrentRuntime>>>,
}

pub(crate) struct TorrentRuntime {
    session: Arc<Session>,
    directory: PathBuf,
    lookups: tokio::sync::Mutex<HashMap<String, tokio::sync::oneshot::Sender<()>>>,
    leases: tokio::sync::Mutex<TorrentLeases>,
    /// `http://127.0.0.1:<port>/torrents`, the librqbit stream API prefix.
    endpoint: String,
}

#[derive(Default)]
struct TorrentLeases {
    next: u64,
    torrents: HashMap<u64, usize>,
    // Each viewer keeps its own selection. The first file is the one it plays, followed
    // by any temporary probes. librqbit has just one only_files set per torrent.
    selections: HashMap<u64, Vec<usize>>,
    descriptors: HashMap<u64, ListOnlyResponse>,
}

impl TorrentLeases {
    fn selected(&self, id: usize) -> HashSet<usize> {
        self.selections.iter()
            .filter(|(lease, _)| self.torrents.get(*lease) == Some(&id))
            .flat_map(|(_, files)| files.iter().copied())
            .collect()
    }

    fn register(&mut self, id: usize) -> u64 {
        self.next += 1;
        self.torrents.insert(self.next, id);
        self.next
    }

    fn torrent(&self, id: u64) -> Result<usize, String> {
        self.torrents.get(&id).copied()
            .ok_or_else(|| "The torrent session ended. Play the source again.".to_string())
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TorrentSessionResponse {
    pub(crate) id: String,
    /// `http://127.0.0.1:<port>/torrents/<id>`; empty until a file is activated.
    pub(crate) base_url: String,
    info_hash: String,
    name: Option<String>,
    pub(crate) files: Vec<TorrentFileResponse>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TorrentFileResponse {
    pub(crate) index: usize,
    pub(crate) name: String,
    pub(crate) path: String,
    pub(crate) length: u64,
    pub(crate) is_pad: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TorrentStatusResponse {
    phase: &'static str,
    progress: f32,
    verified_prefix_bytes: u64,
    verified_bytes: u64,
    download_bytes_per_second: u64,
    peers: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    message: Option<String>,
}

pub fn warm(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        // A failed warm-up leaves the slot empty. A later selection can retry.
        let _ = engine(&app, &app.state::<TorrentEngineState>()).await;
    });
}

// Benchmarks isolate one variable at a time. Never accept arbitrary options
// from the webview or persist an experiment in a user's settings.
fn experiment() -> String {
    if crate::timing::enabled() {
        std::env::var("TANDEM_SWARM_TEST").unwrap_or_default()
    } else {
        String::new()
    }
}

fn trace(stage: &str, candidate: u8) {
    if crate::timing::enabled() {
        if candidate == 0 {
            crate::timing::mark(stage);
        } else {
            crate::timing::mark(&format!("{stage}-{candidate}"));
        }
    }
}

#[tauri::command]
pub async fn torrent_start(
    app: AppHandle,
    state: State<'_, TorrentEngineState>,
    magnet: String,
    file_idx: Option<usize>,
    id: Option<String>,
    candidate: Option<u8>,
    open_key: Option<String>,
) -> Result<TorrentSessionResponse, String> {
    let candidate = candidate.unwrap_or(0);
    let runtime = engine(&app, &state).await?;

    if let Some(file_idx) = file_idx {
        return activate(&runtime, file_idx, id.as_deref(), candidate).await;
    }
    open(&runtime, &magnet, candidate, open_key.as_deref()).await
}

/// Phase one: resolve the metadata and keep the descriptor under a new lease, or share the
/// torrent when it is already in the session. Only [`activate`] starts a stream.
pub(crate) async fn open(
    runtime: &Arc<TorrentRuntime>,
    magnet: &str,
    candidate: u8,
    open_key: Option<&str>,
) -> Result<TorrentSessionResponse, String> {
    trace("session-ready", candidate);
    let hash = Magnet::parse(magnet)
        .map_err(|_| "That source has an invalid info hash.".to_string())?
        .as_id20()
        .ok_or_else(|| "That source has an invalid info hash.".to_string())?;

    if let Some(handle) = runtime.session.get(TorrentIdOrHash::Hash(hash)) {
        let mut leases = runtime.leases.lock().await;
        if runtime.session.get(TorrentIdOrHash::Id(handle.id())).is_some() {
            return describe(&runtime, leases.register(handle.id()), &handle);
        }
    }

    let options = AddTorrentOptions {
        list_only: true,
        ..Default::default()
    };
    let key = open_key.map(str::to_owned).unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    let (cancel, cancelled) = tokio::sync::oneshot::channel();
    runtime.lookups.lock().await.insert(key.clone(), cancel);
    let lookup = runtime.session.add_torrent(AddTorrent::from_url(magnet), Some(options));
    let timeout = if candidate == 0 { METADATA_TIMEOUT } else { PRELOAD_TIMEOUT };
    let result = tokio::select! {
        _ = cancelled => {
            trace("lookup-cancelled", candidate);
            return Err("The torrent request was cancelled.".to_string());
        }
        result = tokio::time::timeout(timeout, lookup) => result,
    };
    runtime.lookups.lock().await.remove(&key);
    let added = result
        .map_err(|_| "The torrent took too long to find peers. Try another source.".to_string())?
        .map_err(|_| "The torrent could not start. Try another source.".to_string())?;

    trace("metadata", candidate);
    let AddTorrentResponse::ListOnly(resolved) = added else {
        return Err("The torrent metadata could not be opened.".to_string());
    };
    let mut leases = runtime.leases.lock().await;
    let used = leases.descriptors.values().map(|d| d.torrent_bytes.len()).sum::<usize>();
    if candidate != 0 && (leases.descriptors.len() >= 2 ||
        used.saturating_add(resolved.torrent_bytes.len()) > MAX_WARM_BYTES) {
        return Err("The preview cache is full. Select the source to open it.".to_string());
    }
    leases.next += 1;
    let lease = leases.next;
    let response = TorrentSessionResponse {
        id: lease.to_string(),
        base_url: String::new(), // Only activation creates a stream.
        info_hash: resolved.info_hash.as_string(),
        name: resolved.info.name().map(|name| name.into_owned()),
        files: resolved.info.iter_file_details().enumerate().map(|(index, file)| {
            let path = file.filename.to_vec().join("/");
            TorrentFileResponse {
                index,
                name: path.rsplit('/').next().unwrap_or_default().to_owned(),
                path,
                length: file.len,
                is_pad: file.attrs().padding,
            }
        }).collect(),
    };
    leases.descriptors.insert(lease, resolved);
    Ok(response)
}

#[tauri::command]
pub async fn torrent_cancel(state: State<'_, TorrentEngineState>, open_key: String) -> Result<(), String> {
    let runtime = current(&state).await?;
    if let Some(cancel) = runtime.lookups.lock().await.remove(&open_key) {
        let _ = cancel.send(());
    }
    Ok(())
}

#[tauri::command]
pub async fn torrent_status(
    state: State<'_, TorrentEngineState>,
    id: String,
) -> Result<TorrentStatusResponse, String> {
    status(&current(&state).await?, &id).await
}

pub(crate) async fn status(
    runtime: &Arc<TorrentRuntime>,
    id: &str,
) -> Result<TorrentStatusResponse, String> {
    let lease: u64 = id
        .parse()
        .map_err(|_| "The torrent session is invalid.".to_string())?;
    let (id, selected) = {
        let leases = runtime.leases.lock().await;
        (leases.torrent(lease)?, leases.selections.get(&lease).and_then(|files| files.first()).copied())
    };
    let handle = runtime
        .session
        .get(TorrentIdOrHash::Id(id))
        .ok_or_else(|| "The torrent session ended. Play the source again.".to_string())?;
    let stats = handle.stats();

    let (download_bytes_per_second, peers): (u64, u32) = stats
        .live
        .as_ref()
        .map(|live| (live.download_speed.as_bytes(), live.snapshot.peer_stats.live))
        .unwrap_or((0, 0));
    // A room's browser may be watching a different encoding from the host.
    let (verified_bytes, total_bytes) = selected.and_then(|file| {
        let bytes = *stats.file_progress.get(file)?;
        let size = handle.with_metadata(|meta| meta.file_infos[file].len).ok()?;
        Some((bytes, size))
    }).unwrap_or((stats.progress_bytes, stats.total_bytes));
    let progress = if total_bytes == 0 {
        0.0
    } else {
        (verified_bytes as f32 / total_bytes as f32).clamp(0.0, 1.0)
    };
    let phase = match stats.state {
        TorrentStatsState::Initializing { .. } => "metadata",
        TorrentStatsState::Live => "ready",
        TorrentStatsState::Paused => "paused",
        TorrentStatsState::Error => "error",
    };

    // A verified tail or a later seek must never count towards the opening bytes.
    let verified_prefix_bytes = (|| {
        let file = selected?;
        let api = librqbit::Api::new(runtime.session.clone(), None, None);
        let (pieces, _) = api.api_dump_haves(TorrentIdOrHash::Id(id)).ok()?;
        handle.with_metadata(|meta| {
            let entry = &meta.file_infos[file];
            let end = entry.piece_range.clone().find(|i| !pieces[*i as usize])
                .unwrap_or(entry.piece_range.end);
            (u64::from(end) * u64::from(meta.lengths().default_piece_length()))
                .saturating_sub(entry.offset_in_torrent).min(entry.len)
        }).ok()
    })().unwrap_or_default();
    Ok(TorrentStatusResponse {
        verified_prefix_bytes,
        verified_bytes,
        phase,
        progress,
        download_bytes_per_second,
        peers,
        message: stats.error,
    })
}

#[tauri::command]
pub async fn torrent_stop(
    state: State<'_, TorrentEngineState>,
    id: String,
) -> Result<(), String> {
    let Some(runtime) = current(&state).await.ok() else {
        return Ok(());
    };
    stop(&runtime, &id).await
}

pub(crate) async fn stop(runtime: &Arc<TorrentRuntime>, id: &str) -> Result<(), String> {
    let Ok(lease) = id.parse::<u64>() else {
        return Ok(());
    };
    let mut leases = runtime.leases.lock().await;
    if leases.descriptors.remove(&lease).is_some() {
        crate::timing::mark("descriptor-released");
        return Ok(());
    }
    let Some(id) = leases.torrents.remove(&lease) else {
        return Ok(());
    };
    let selected = leases.selections.remove(&lease);
    if leases.torrents.values().any(|other| *other == id) {
        if selected.is_some() {
            if let Some(handle) = runtime.session.get(TorrentIdOrHash::Id(id)) {
                runtime.session.update_only_files(&handle, &leases.selected(id)).await
                    .map_err(|_| "The torrent could not release that file.".to_string())?;
            }
        }
        return Ok(());
    }
    // Each download has a private directory. Only its last lease may remove it.
    runtime.session.delete(TorrentIdOrHash::Id(id), true).await
        .map_err(|_| "Tandem could not remove the stream cache.".to_string())?;
    crate::timing::mark("stream-removed");
    Ok(())
}

/// Apply the union while holding the same lock as stop, so a concurrent viewer's file
/// cannot disappear between choosing a set and handing it to the session.
pub(crate) async fn select_files(
    runtime: &Arc<TorrentRuntime>,
    lease: u64,
    files: Vec<usize>,
) -> Result<(), String> {
    let mut leases = runtime.leases.lock().await;
    let id = leases.torrent(lease)?;
    let handle = runtime.session.get(TorrentIdOrHash::Id(id))
        .ok_or_else(|| "The torrent session ended. Play the source again.".to_string())?;
    let previous = leases.selections.insert(lease, files);
    if runtime.session.update_only_files(&handle, &leases.selected(id)).await.is_err() {
        leases.selections.remove(&lease);
        if let Some(old) = previous {
            leases.selections.insert(lease, old);
        }
        return Err("The torrent could not open that file.".to_string());
    }
    Ok(())
}

pub(crate) async fn activate(
    runtime: &Arc<TorrentRuntime>,
    file_idx: usize,
    id: Option<&str>,
    candidate: u8,
) -> Result<TorrentSessionResponse, String> {
    let lease: u64 = id
        .ok_or_else(|| "The torrent session is invalid.".to_string())?
        .parse()
        .map_err(|_| "The torrent session is invalid.".to_string())?;
    let (id, handle) = {
        let mut leases = runtime.leases.lock().await;
        if let Some(resolved) = leases.descriptors.remove(&lease) {
            let trial = experiment();
            let window = match trial.as_str() {
                "window16" => 16,
                "window64" => 64,
                "window128" => 128,
                _ => 32,
            };
            let timeout = if trial == "timeout5" { 5 } else { 8 };
            let limit = if trial == "peers192" { 192 } else { 128 };
            let connect = if trial == "connect8" { 8 } else { 10 };
            crate::timing::mark(&format!(
                "transport window={window} timeout={timeout} connect={connect} limit={limit} utp={} listening={} announcing={}",
                trial == "utp", runtime.session.listen_addr().is_some(), runtime.session.announce_port().is_some()
            ));
            // Importing a paused magnet loses the peers discovered during resolution.
            // Reuse the descriptor and those endpoints without a second DHT lookup.
            let options = AddTorrentOptions {
                paused: true,
                sub_folder: Some(format!("torrent-{}", uuid::Uuid::new_v4())),
                only_files: Some(vec![file_idx]),
                initial_peers: Some(resolved.seen_peers),
                peer_limit: Some(limit),
                peer_opts: Some(librqbit::PeerConnectionOptions {
                    max_request_window: Some(window),
                    read_write_timeout: Some(Duration::from_secs(timeout)),
                    connect_timeout: Some(Duration::from_secs(connect)),
                    ..Default::default()
                }),
                ..Default::default()
            };
            let added = runtime.session.add_torrent(AddTorrent::from_bytes(resolved.torrent_bytes), Some(options))
                .await.map_err(|_| "The torrent metadata could not be opened.".to_string())?;
            let handle = added.into_handle().ok_or_else(|| "The torrent did not start.".to_string())?;
            trace("descriptor-opened", candidate);
            leases.torrents.insert(lease, handle.id());
            (handle.id(), handle)
        } else {
            let id = leases.torrent(lease)?;
            let handle = runtime.session.get(TorrentIdOrHash::Id(id))
                .ok_or_else(|| "The torrent session ended. Play the source again.".to_string())?;
            (id, handle)
        }
    };

    tokio::time::timeout(INITIALIZE_TIMEOUT, handle.wait_until_initialized())
        .await
        .map_err(|_| "The torrent took too long to start. Try another source.".to_string())?
        .map_err(|_| "The torrent could not start. Try another source.".to_string())?;

    trace("file-checked", candidate);
    let file_count = handle
        .with_metadata(|metadata| metadata.file_infos.len())
        .map_err(|_| "The torrent did not report its files. Try another source.".to_string())?;
    if file_idx >= file_count {
        return Err("The torrent does not have that file.".to_string());
    }

    select_files(runtime, lease, vec![file_idx]).await?;
    // Register the head before connecting peers. librqbit gives streams
    // priority over the general file queue, even before mpv opens its URL.
    let head = handle.clone().stream(file_idx).await.ok();
    // Give the last partial piece its own cursor: the last few bytes
    // of an MP4 may be in a different piece than the last 2 MiB's start.
    let mut tail = handle.clone().stream(file_idx).await.ok();
    if let Some(reader) = &mut tail {
        let _ = reader.seek(std::io::SeekFrom::End(-1)).await;
    }
    if matches!(handle.stats().state, TorrentStatsState::Paused) {
        runtime
            .session
            .unpause(&handle)
            .await
            .map_err(|_| "The torrent could not start.".to_string())?;
    }

    trace("stream-ready", candidate);
    crate::torrent_stream::trace_pieces(runtime.session.clone(), id, file_idx, candidate);
    if let Some(mut head) = head {
        tauri::async_runtime::spawn(async move {
            // Android's urgent opening window stays active until its first
            // 4 MiB are verified, without delaying handoff to the player.
            let mut first = [0u8; 1];
            if let Ok(Ok(1)) = tokio::time::timeout(Duration::from_secs(30), head.read(&mut first)).await {
                trace("first-piece", candidate);
                let mut opening = head.take(4 * 1024 * 1024 - 1);
                let _ = tokio::time::timeout(Duration::from_secs(5), async {
                    tokio::io::copy(&mut opening, &mut tokio::io::sink()).await
                }).await;
            }
        });
    }
    if let Some(mut tail) = tail {
        tauri::async_runtime::spawn(async move {
            let mut last = [0u8; 1];
            if let Ok(Ok(1)) = tokio::time::timeout(Duration::from_secs(20), tail.read(&mut last)).await {
                trace("last-piece", candidate);
            }
        });
    }
    // Match StandaloneEngine.TAIL_BYTES. MP4 indexes can live at EOF.
    // Overlap this small read with the initial probe rather than waiting
    // for the demuxer to seek there after it has consumed the header.
    let tail_handle = handle.clone();
    tauri::async_runtime::spawn(async move {
        const TAIL: u64 = 2 * 1024 * 1024;
        let _ = tokio::time::timeout(Duration::from_secs(20), async move {
            let Ok(mut tail) = tail_handle.stream(file_idx).await else { return };
            let size = tail.len();
            if size > TAIL && tail.seek(std::io::SeekFrom::Start(size - TAIL)).await.is_ok() {
                if tokio::io::copy(&mut tail, &mut tokio::io::sink()).await.is_ok() {
                    trace("tail-ready", candidate);
                }
            }
        }).await;
    });
    describe(runtime, lease, &handle)
}

fn describe(
    runtime: &TorrentRuntime,
    lease: u64,
    handle: &ManagedTorrent,
) -> Result<TorrentSessionResponse, String> {
    let files = handle
        .with_metadata(|metadata| {
            metadata
                .file_infos
                .iter()
                .enumerate()
                .map(|(index, file)| TorrentFileResponse {
                    index,
                    name: file
                        .relative_filename
                        .file_name()
                        .map(|name| name.to_string_lossy().into_owned())
                        .unwrap_or_default(),
                    path: file.relative_filename.to_string_lossy().replace('\\', "/"),
                    length: file.len,
                    is_pad: file.attrs.padding,
                })
                .collect::<Vec<_>>()
        })
        .map_err(|_| "The torrent did not report its files. Try another source.".to_string())?;

    Ok(TorrentSessionResponse {
        id: lease.to_string(),
        base_url: format!("{}/{}", runtime.endpoint, handle.id()),
        info_hash: handle.info_hash().as_string(),
        name: handle.name(),
        files,
    })
}

pub(crate) async fn engine(
    app: &AppHandle,
    state: &TorrentEngineState,
) -> Result<Arc<TorrentRuntime>, String> {
    let mut slot = state.runtime.lock().await;
    if let Some(runtime) = slot.as_ref() {
        return Ok(runtime.clone());
    }

    crate::timing::mark("session-start");
    // Give repeatable cold-start benchmarks their own data without clearing user downloads.
    let cache = if crate::timing::enabled() && std::env::var("TANDEM_COLD_CACHE").as_deref() == Ok("1") {
        std::env::temp_dir().join(format!("tandem-cold-{}", std::process::id()))
    } else {
        app.path()
            .app_cache_dir()
            .map_err(|_| "Tandem could not find its cache folder.".to_string())?
            .join("torrents")
    };
    // Android TorrentStorage.kt keeps media private to a single live session.
    // The single-instance plugin runs before warmup. Recover crashed sessions
    // only inside our own namespace, leaving legacy and unrelated files alone.
    let streams = cache.join("streams");
    if let Ok(entries) = std::fs::read_dir(&streams) {
        for entry in entries.flatten() {
            if entry.file_name().to_string_lossy().strip_prefix("session-")
                .is_some_and(|id| uuid::Uuid::parse_str(id).is_ok())
                && entry.file_type().is_ok_and(|kind| kind.is_dir())
            {
                let _ = std::fs::remove_dir_all(entry.path());
            }
        }
    }
    let directory = streams.join(format!("session-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&directory)
        .map_err(|_| "Tandem could not create its torrent cache.".to_string())?;

    let options = SessionOptions {
        dht: Some(DhtSessionConfig {
            bootstrap_addrs: Some(DHT_ROUTERS.iter().map(|router| router.to_string()).collect()),
            persistence: None,
            port: None,
        }),
        listen: Some(ListenerOptions {
            mode: if experiment() == "utp" { librqbit::ListenerMode::TcpAndUtp }
                else { librqbit::ListenerMode::TcpOnly },
            ..Default::default()
        }),
        client_name_and_version: Some("Tandem/0.1 (Desktop)".to_string()),
        ..Default::default()
    };
    let session = Session::new_with_opts(directory.clone(), options)
        .await
        .map_err(|_| "The torrent engine could not start.".to_string())?;

    let endpoint = crate::torrent_stream::listen(session.clone()).await?;

    let runtime = Arc::new(TorrentRuntime {
        session,
        directory,
        lookups: Default::default(),
        leases: tokio::sync::Mutex::default(),
        endpoint,
    });
    crate::timing::mark("session-up");
    *slot = Some(runtime.clone());
    Ok(runtime)
}

async fn current(state: &TorrentEngineState) -> Result<Arc<TorrentRuntime>, String> {
    state
        .runtime
        .lock()
        .await
        .as_ref()
        .cloned()
        .ok_or_else(|| "The torrent engine is not running.".to_string())
}

pub async fn shutdown(state: &TorrentEngineState) {
    let Some(runtime) = state.runtime.lock().await.take() else { return };
    runtime.lookups.lock().await.clear();
    let mut leases = runtime.leases.lock().await;
    leases.descriptors.clear();
    let ids = runtime.session.with_torrents(|all| all.map(|(id, _)| id).collect::<Vec<_>>());
    for id in ids {
        let _ = runtime.session.delete(TorrentIdOrHash::Id(id), true).await;
    }
    if std::fs::remove_dir_all(&runtime.directory).is_ok() {
        crate::timing::mark("session-removed");
    }
}


#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn probing_and_releasing_a_sibling_preserves_the_hosts_file() {
        let mut leases = TorrentLeases::default();
        let host = leases.register(7);
        let room = leases.register(7);
        let other = leases.register(8);
        leases.selections.insert(host, vec![1]);
        leases.selections.insert(other, vec![0]);
        leases.selections.insert(room, vec![1, 2, 3]);
        assert_eq!(leases.selected(7), HashSet::from([1, 2, 3]));
        leases.selections.insert(room, vec![2]);
        assert_eq!(leases.selected(7), HashSet::from([1, 2]));
        leases.selections.remove(&room);
        assert_eq!(leases.selected(7), HashSet::from([1]));
    }
}
