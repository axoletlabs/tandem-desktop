//! Torrent playback for Tandem desktop.
//!
//! One librqbit [`Session`] owns the downloads, and one read-only HTTP endpoint on
//! `127.0.0.1:<ephemeral>` serves `/torrents/{id}/stream/{file_idx}`. That route answers GET,
//! HEAD and one `Range: bytes=` exactly as a media element needs.
//!
//! The frontend calls `torrent_start` twice per source. The first call resolves metadata and
//! leaves the torrent paused, so the TypeScript `FileSelection` port can pick the file; the
//! second call selects that file (`update_only_files`) and unpauses it. `torrent_status` and
//! `torrent_stop` complete the contract. `torrent_start` therefore takes `fileIdx: number | null`
//! and `id: string | null`.
//!
//! Stream URLs are loopback-only and carry no credentials. Never relay them to a room guest:
//! the relay shares the magnet parameters (info hash and trackers) instead.

use std::{
    collections::{HashMap, HashSet},
    sync::Arc,
    time::Duration,
};

use librqbit::{
    AddTorrent, AddTorrentOptions, AddTorrentResponse, DhtSessionConfig, ListenerOptions,
    Magnet, ManagedTorrent, Session, SessionOptions, TorrentStatsState,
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

const METADATA_TIMEOUT: Duration = Duration::from_secs(120);
const INITIALIZE_TIMEOUT: Duration = Duration::from_secs(60);

#[derive(Default)]
pub struct TorrentEngineState {
    runtime: tokio::sync::Mutex<Option<Arc<TorrentRuntime>>>,
}

struct TorrentRuntime {
    session: Arc<Session>,
    leases: tokio::sync::Mutex<TorrentLeases>,
    /// `http://127.0.0.1:<port>/torrents`, the librqbit stream API prefix.
    endpoint: String,
}

#[derive(Default)]
struct TorrentLeases {
    next: u64,
    torrents: HashMap<u64, usize>,
}

impl TorrentLeases {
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
    id: String,
    base_url: String,
    info_hash: String,
    name: Option<String>,
    files: Vec<TorrentFileResponse>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TorrentFileResponse {
    index: usize,
    name: String,
    path: String,
    length: u64,
    is_pad: bool,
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
) -> Result<TorrentSessionResponse, String> {
    let candidate = candidate.unwrap_or(0);
    let runtime = engine(&app, &state).await?;

    if let Some(file_idx) = file_idx {
        return activate(&runtime, file_idx, id.as_deref(), candidate).await;
    }

    trace("session-ready", candidate);
    let hash = Magnet::parse(&magnet)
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
    let added = tokio::time::timeout(
        METADATA_TIMEOUT,
        runtime
            .session
            .add_torrent(AddTorrent::from_url(magnet.as_str()), Some(options)),
    )
    .await
    .map_err(|_| "The torrent took too long to find peers. Try another source.".to_string())?
    .map_err(|_| "The torrent could not start. Try another source.".to_string())?;

    trace("metadata", candidate);
    // Pausing a magnet directly discards the peer stream in librqbit. Import
    // the resolved metadata with those endpoints as seeds for unpause instead.
    let added = match added {
        AddTorrentResponse::ListOnly(resolved) => {
            let options = AddTorrentOptions {
                paused: true,
                overwrite: true,
                initial_peers: Some(resolved.seen_peers),
                ..Default::default()
            };
            runtime.session.add_torrent(AddTorrent::from_bytes(resolved.torrent_bytes), Some(options))
                .await
                .map_err(|_| "The torrent metadata could not be opened.".to_string())?
        }
        managed => managed,
    };
    match added {
        AddTorrentResponse::Added(id, handle) | AddTorrentResponse::AlreadyManaged(id, handle) => {
            let mut leases = runtime.leases.lock().await;
            if runtime.session.get(TorrentIdOrHash::Id(id)).is_none() {
                return Err("The torrent session ended. Play the source again.".to_string());
            }
            describe(&runtime, leases.register(id), &handle)
        }
        AddTorrentResponse::ListOnly(_) => Err("The torrent did not start.".to_string()),
    }
}

#[tauri::command]
pub async fn torrent_status(
    state: State<'_, TorrentEngineState>,
    id: String,
) -> Result<TorrentStatusResponse, String> {
    let runtime = current(&state).await?;
    let lease: u64 = id
        .parse()
        .map_err(|_| "The torrent session is invalid.".to_string())?;
    let id = runtime.leases.lock().await.torrent(lease)?;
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
    let progress = if stats.total_bytes == 0 {
        0.0
    } else {
        (stats.progress_bytes as f32 / stats.total_bytes as f32).clamp(0.0, 1.0)
    };
    let phase = match stats.state {
        TorrentStatsState::Initializing { .. } => "metadata",
        TorrentStatsState::Live => "ready",
        TorrentStatsState::Paused => "paused",
        TorrentStatsState::Error => "error",
    };

    // A verified tail or a later seek must never count towards the opening bytes.
    let verified_prefix_bytes = (|| {
        let file = *handle.only_files()?.first()?;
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
        verified_bytes: stats.progress_bytes,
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
    let Ok(lease) = id.parse::<u64>() else {
        return Ok(());
    };
    let mut leases = runtime.leases.lock().await;
    let Some(id) = leases.torrents.remove(&lease) else {
        return Ok(());
    };
    if leases.torrents.values().any(|other| *other == id) {
        return Ok(());
    }
    // Forget the torrent and keep the cached bytes, so replaying it is fast. Stopping is
    // idempotent: a room switch can race the start it cancels.
    let _ = runtime
        .session
        .delete(TorrentIdOrHash::Id(id), false)
        .await;
    Ok(())
}

async fn activate(
    runtime: &Arc<TorrentRuntime>,
    file_idx: usize,
    id: Option<&str>,
    candidate: u8,
) -> Result<TorrentSessionResponse, String> {
    let lease: u64 = id
        .ok_or_else(|| "The torrent session is invalid.".to_string())?
        .parse()
        .map_err(|_| "The torrent session is invalid.".to_string())?;
    let id = runtime.leases.lock().await.torrent(lease)?;
    let handle = runtime
        .session
        .get(TorrentIdOrHash::Id(id))
        .ok_or_else(|| "The torrent session ended. Play the source again.".to_string())?;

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

    runtime
        .session
        .update_only_files(&handle, &HashSet::from([file_idx]))
        .await
        .map_err(|_| "The torrent could not open that file.".to_string())?;
    // Register the head before connecting peers. librqbit gives streams
    // priority over the general file queue, even before mpv opens its URL.
    let head = handle.clone().stream(file_idx).await.ok();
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
            // Release the priority cursor after the first verified piece. Later
            // seeks should only compete with the player's own range requests.
            let mut first = [0u8; 1];
            if let Ok(Ok(1)) = tokio::time::timeout(Duration::from_secs(30), head.read(&mut first)).await {
                trace("first-piece", candidate);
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

async fn engine(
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
    std::fs::create_dir_all(&cache)
        .map_err(|_| "Tandem could not create its torrent cache.".to_string())?;

    let options = SessionOptions {
        dht: Some(DhtSessionConfig {
            bootstrap_addrs: Some(DHT_ROUTERS.iter().map(|router| router.to_string()).collect()),
            persistence: None,
            port: None,
        }),
        listen: Some(ListenerOptions::default()),
        client_name_and_version: Some("Tandem/0.1 (Desktop)".to_string()),
        ..Default::default()
    };
    let session = Session::new_with_opts(cache, options)
        .await
        .map_err(|_| "The torrent engine could not start.".to_string())?;

    let endpoint = crate::torrent_stream::listen(session.clone()).await?;

    let runtime = Arc::new(TorrentRuntime {
        session,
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
