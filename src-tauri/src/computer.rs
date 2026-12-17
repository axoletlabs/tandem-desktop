//! "Use my computer": the desktop app serves its own app bundle to phones on the same Wi-Fi.
//!
//! An HTTPS page cannot play `http://<lan-ip>` media (measured, see docs/web-app.md), so the
//! page a phone opens has to come from this computer over plain HTTP, which makes the video
//! same-origin. One listener serves the embedded app at `/`, marked with a JSON block, and a
//! small API under `/__tandem`:
//!
//! - `GET /__tandem/status` says whether the caller is paired. Without a token it answers
//!   `paired: false`; with a token the computer no longer knows, 401.
//! - `POST /__tandem/pair { code, name }` exchanges the six-digit code from Settings for a
//!   token. A code works once, expires, and wrong guesses are limited per phone.
//! - `POST /__tandem/streams { magnet, fileIdx, filename }` opens a torrent the way the desktop
//!   player does and answers the media URL. Every route but the first two needs the token.
//! - `GET|DELETE /__tandem/streams/{id}` and `GET|HEAD /__tandem/streams/{id}/media`.
//!
//! A video element cannot send headers, so the media URL carries the stream's unguessable id
//! instead of the token; only the phone that started the stream is told it. A stream its phone
//! stops asking about (`GET /__tandem/streams/{id}`, once a second while its player is open) is
//! stopped and its cache removed, so a phone that leaves does not keep a download running.
//!
//! Away from home the same server is an engine on the Tandem relay ([`relay`]): the switch
//! starts both, the pairing code and the table of streams are shared, and the relay reads its
//! ranges from this server's own media route over loopback.

use std::{
    collections::{HashMap, VecDeque},
    io::Write,
    net::{IpAddr, Ipv4Addr, SocketAddr, SocketAddrV4},
    path::{Path as FsPath, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use axum::{
    Router,
    body::{Body, Bytes},
    extract::{ConnectInfo, Path, State as AxumState},
    http::{HeaderMap, HeaderValue, Method, StatusCode, header},
    response::{IntoResponse, Response},
    routing::{any, get, post},
};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::{net::TcpListener, sync::watch};
use uuid::Uuid;

use crate::{lan, lan_media, torrent};

mod browser;
mod relay;

use browser::BrowserInfo;

/// Next to the LAN room port (8987). Another program on it means an ephemeral port.
const PREFERRED_PORT: u16 = 8988;
/// A code outlives typing it in once; "New code" on the desktop makes a fresh one.
const CODE_TTL: Duration = Duration::from_secs(10 * 60);
const ATTEMPT_WINDOW: Duration = Duration::from_secs(60);
const MAX_ATTEMPTS: usize = 5;
const MAX_BODY_BYTES: usize = 8 * 1024;
const MAX_PHONES: usize = 16;
const MAX_STREAMS: usize = 4;
const MAX_STREAMS_PER_PHONE: usize = 2;
/// The player asks for its stream's status once a second, paused or not.
const IDLE_LIMIT: Duration = Duration::from_secs(180);
const SWEEP_INTERVAL: Duration = Duration::from_secs(30);
const STOP_GRACE: Duration = Duration::from_secs(3);
const PAIRING_FILE: &str = "computer-pairing.json";
/// The id of the JSON block the phone's app looks for in `index.html`.
const BOOT_ID: &str = "tandem-computer";
const COULD_NOT_START: &str = "Could not start the computer server. Try again.";
const COULD_NOT_SAVE: &str = "The pairings could not be saved.";
const TURN_ON_FIRST: &str = "Turn on Use my computer first.";
const UNPAIRED: &str = "Pair this phone with the computer first.";
const UNKNOWN_PHONE: &str = "This phone is no longer paired with the computer.";
const WRONG_CODE: &str = "That code is wrong or has expired.";
const TOO_MANY_CODES: &str = "Too many wrong codes. Wait a minute, then try again.";
const NO_ENGINE: &str = "The torrent engine is not available.";
const TOO_MANY_STREAMS: &str = "Too many streams are open on the computer. Stop one and try again.";
const TOO_MANY_PHONES: &str = "Forget a paired phone before adding another.";
const NOT_BY_NAME: &str = "Open this page by the computer's address, not by its name.";
const STREAM_ENDED: &str = "The stream ended. Play the source again.";

const VIDEO_EXTENSIONS: [&str; 16] = [
    "mkv", "mp4", "m4v", "avi", "mov", "webm", "ts", "m2ts", "mts",
    "mpg", "mpeg", "wmv", "flv", "ogv", "divx", "vob",
];

/// Tauri managed state. Pairings outlive the listener; the listener exists while switched on.
#[derive(Default)]
pub struct ComputerState {
    running: tokio::sync::Mutex<Option<Running>>,
    pairings: Arc<Mutex<Vec<Phone>>>,
}

struct Running {
    shared: Arc<Shared>,
    address: Option<Ipv4Addr>,
    port: u16,
    stop: watch::Sender<bool>,
    task: tauri::async_runtime::JoinHandle<()>,
}

/// Everything the commands and the listener share while the server runs.
struct Shared {
    version: &'static str,
    computer: String,
    /// The embedded app bundle, by URL path.
    assets: Arc<dyn Fn(String) -> Option<BundleFile> + Send + Sync>,
    /// The desktop pane re-reads its info after every change.
    notify: Arc<dyn Fn() + Send + Sync>,
    pairings: Arc<Mutex<Vec<Phone>>>,
    pairing_file: Option<PathBuf>,
    code: Mutex<Option<PairingCode>>,
    attempts: Limiter,
    /// `None` only in tests, which have no app to start torrents with.
    torrents: Option<TorrentAccess>,
    streams: Arc<Mutex<Streams>>,
    /// The link to the Tandem relay while the server runs; `None` only in tests.
    relay: Mutex<Option<Arc<relay::Link>>>,
    /// Set before the listener closes, so a start still in flight releases its torrent.
    closing: AtomicBool,
}

/// One file of the embedded app bundle, as the asset resolver hands it over.
struct BundleFile {
    bytes: Vec<u8>,
    mime_type: String,
    csp_header: Option<String>,
}

#[derive(Clone, Serialize, Deserialize)]
struct Phone {
    token: String,
    name: String,
    /// Unix time in milliseconds.
    paired_at: u64,
}

#[derive(Clone)]
struct PairingCode {
    digits: String,
    expires: Instant,
}

/// Wrong codes are counted per phone address inside a moving window.
#[derive(Default)]
struct Limiter {
    attempts: Mutex<HashMap<IpAddr, VecDeque<Instant>>>,
}

/// One phone's open torrent: its lease in the engine and the proxy a video element reads.
struct Stream {
    browser: BrowserInfo,
    phone: String,
    lease: String,
    proxy: lan_media::Proxy,
    seen: Instant,
}

/// The open streams and the starts still in flight. A start in flight holds a torrent lease
/// before it has a stream, so it counts against the same limits.
#[derive(Default)]
struct Streams {
    open: HashMap<String, Stream>,
    starting: HashMap<String, usize>,
}

/// A start in flight. It holds its place until the task that owns it ends, however that ends.
struct Reservation {
    streams: Arc<Mutex<Streams>>,
    phone: String,
}

impl Drop for Reservation {
    fn drop(&mut self) {
        let mut streams = self.streams.lock().unwrap();
        if let Some(count) = streams.starting.get_mut(&self.phone) {
            *count -= 1;
            if *count == 0 {
                streams.starting.remove(&self.phone);
            }
        }
    }
}

/// Takes a place for a start, or says why none is left. Open streams and starts in flight
/// count together, so parallel requests cannot pass the limits side by side.
fn reserve(shared: &Shared, phone: &Phone) -> Result<Reservation, Response> {
    let mut streams = shared.streams.lock().unwrap();
    let mine = streams.open.values().filter(|stream| same_secret(&stream.phone, &phone.token)).count()
        + streams.starting.get(&phone.token).copied().unwrap_or(0);
    let all = streams.open.len() + streams.starting.values().sum::<usize>();
    if all >= MAX_STREAMS || mine >= MAX_STREAMS_PER_PHONE {
        return Err(refused(StatusCode::TOO_MANY_REQUESTS, TOO_MANY_STREAMS));
    }
    *streams.starting.entry(phone.token.clone()).or_default() += 1;
    Ok(Reservation { streams: shared.streams.clone(), phone: phone.token.clone() })
}

/// The desktop torrent engine behind a phone's stream: the steps the player's engine runs.
#[derive(Clone)]
struct TorrentAccess {
    app: AppHandle,
}

/// What the host of a room asks its computer for ("Watch together" over the relay).
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoomShare {
    /// The room's code, as the relay knows it.
    room: String,
    magnet: String,
    file_idx: Option<usize>,
    filename: Option<String>,
}

/// The stream the relay made of a room's file, for the guests to read.
#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct SharedRoom {
    pub(crate) id: String,
    pub(crate) url: String,
    pub(crate) size: u64,
    pub(crate) mime: String,
    #[serde(flatten)]
    browser: BrowserInfo,
}

/// What the desktop's Settings read. Sent as camelCase.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ComputerInfo {
    running: bool,
    /// `http://<address>:<port>/`, once the server runs on a known address.
    #[serde(skip_serializing_if = "Option::is_none")]
    url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    address: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    port: Option<u16>,
    /// Six digits while the server runs.
    #[serde(skip_serializing_if = "Option::is_none")]
    code: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    code_expires_in_seconds: Option<u64>,
    /// True while the computer is connected to the Tandem relay, for phones away from home.
    #[serde(skip_serializing_if = "Option::is_none")]
    relay_connected: Option<bool>,
    phones: Vec<PhoneInfo>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct PhoneInfo {
    name: String,
    paired_at: u64,
}

#[derive(Deserialize)]
struct PairRequest {
    code: String,
    name: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct StreamRequest {
    magnet: String,
    file_idx: Option<usize>,
    filename: Option<String>,
}

#[derive(Serialize, Deserialize)]
struct PairingFile {
    phones: Vec<Phone>,
}

#[tauri::command]
pub async fn computer_start(
    app: AppHandle,
    state: State<'_, ComputerState>,
) -> Result<ComputerInfo, String> {
    let mut slot = state.running.lock().await;
    if let Some(running) = slot.as_ref() {
        return Ok(info_of(running));
    }
    let pairing_file = pairing_path(&app)?;
    let folder = pairing_file.parent().map(|dir| dir.to_path_buf());
    read_pairings(&pairing_file, &state.pairings);

    let address = lan::lan_address();
    let (listener, port) = listen().await?;
    let notify = notify_with(&app);
    let shared = Arc::new(Shared {
        version: env!("CARGO_PKG_VERSION"),
        computer: computer_name(),
        assets: assets_of(&app),
        notify,
        pairings: state.pairings.clone(),
        pairing_file: Some(pairing_file),
        code: Mutex::new(Some(PairingCode::generate(Instant::now()))),
        attempts: Limiter::default(),
        torrents: Some(TorrentAccess { app: app.clone() }),
        streams: Arc::new(Mutex::new(Streams::default())),
        relay: Mutex::new(None),
        closing: AtomicBool::new(false),
    });
    // Away from home: the same server and the same code, reached through the Tandem relay.
    let link = relay::Link::start(shared.clone(), port, folder, None)?;
    *shared.relay.lock().unwrap() = Some(link);
    let (stop, stopped) = watch::channel(false);
    let task = serve(listener, shared.clone(), stopped);
    let info = info_values(&shared, address, port, Instant::now());
    (shared.notify)();
    *slot = Some(Running { shared, address, port, stop, task });
    Ok(info)
}

#[tauri::command]
pub async fn computer_stop(state: State<'_, ComputerState>) -> Result<(), String> {
    let Some(mut running) = state.running.lock().await.take() else {
        return Ok(());
    };
    running.shared.closing.store(true, Ordering::SeqCst);
    let link = running.shared.relay.lock().unwrap().take();
    if let Some(link) = link {
        link.stop().await;
    }
    // The cleanup runs to the end even when the caller stops waiting for it.
    let shared = running.shared.clone();
    let mut cleanup = tauri::async_runtime::spawn(async move { stop_all(&shared).await });
    let _ = running.stop.send(true);
    let _ = tokio::time::timeout(STOP_GRACE, &mut cleanup).await;
    if tokio::time::timeout(STOP_GRACE, &mut running.task).await.is_err() {
        running.task.abort();
        let _ = running.task.await;
    }
    (running.shared.notify)();
    Ok(())
}

#[tauri::command]
pub async fn computer_info(state: State<'_, ComputerState>) -> Result<ComputerInfo, String> {
    let slot = state.running.lock().await;
    Ok(slot.as_ref().map(info_of).unwrap_or_else(ComputerInfo::stopped))
}

#[tauri::command]
pub async fn computer_new_code(state: State<'_, ComputerState>) -> Result<ComputerInfo, String> {
    let slot = state.running.lock().await;
    let Some(running) = slot.as_ref() else {
        return Err(TURN_ON_FIRST.to_string());
    };
    let code = PairingCode::generate(Instant::now());
    let left = code.expires.saturating_duration_since(Instant::now());
    let digits = code.digits.clone();
    *running.shared.code.lock().unwrap() = Some(code);
    // The relay shows the same code, for a phone away from home.
    let link = running.shared.relay.lock().unwrap().clone();
    if let Some(link) = link {
        link.set_code(&digits, left);
    }
    (running.shared.notify)();
    Ok(info_of(running))
}

#[tauri::command]
pub async fn computer_forget_phones(
    state: State<'_, ComputerState>,
) -> Result<ComputerInfo, String> {
    let slot = state.running.lock().await;
    let Some(running) = slot.as_ref() else {
        return Err(TURN_ON_FIRST.to_string());
    };
    forget_all(&running.shared)?;
    let link = running.shared.relay.lock().unwrap().clone();
    if let Some(link) = link {
        link.forget_phones().await?;
    }
    // A forgotten phone's streams end with its pairing.
    stop_all(&running.shared).await;
    (running.shared.notify)();
    Ok(info_of(running))
}

/// The relay link of the running server. Switched off, there is none to share a room through.
async fn running_link(state: &ComputerState) -> Option<Arc<relay::Link>> {
    let slot = state.running.lock().await;
    slot.as_ref().and_then(|running| running.shared.relay.lock().unwrap().clone())
}

/// Opens this computer's file on the relay for the guests of a room hosted here.
#[tauri::command]
pub async fn computer_room_share(state: State<'_, ComputerState>, share: RoomShare) -> Result<SharedRoom, String> {
    let Some(link) = running_link(&state).await else {
        return Err(TURN_ON_FIRST.to_string());
    };
    link.share(&share.room, share.magnet, share.file_idx, share.filename).await
}

/// Ends the stream of a room its host has left.
#[tauri::command]
pub async fn computer_room_unshare(state: State<'_, ComputerState>, id: String) -> Result<(), String> {
    if let Some(link) = running_link(&state).await {
        link.unshare(&id);
    }
    Ok(())
}

pub async fn shutdown(state: &ComputerState) {
    if let Some(running) = state.running.lock().await.take() {
        running.shared.closing.store(true, Ordering::SeqCst);
        let link = running.shared.relay.lock().unwrap().take();
        if let Some(link) = link {
            link.stop().await;
        }
        let _ = running.stop.send(true);
        running.task.abort();
        let _ = running.task.await;
    }
}

fn info_of(running: &Running) -> ComputerInfo {
    info_values(&running.shared, running.address, running.port, Instant::now())
}

fn info_values(shared: &Shared, address: Option<Ipv4Addr>, port: u16, now: Instant) -> ComputerInfo {
    let code = shared.code.lock().unwrap().as_ref().filter(|code| code.expires > now).cloned();
    let relay = shared.relay.lock().unwrap().clone();
    let mut phones: Vec<PhoneInfo> = shared.pairings.lock().unwrap().iter().map(|phone| PhoneInfo {
        name: phone.name.clone(),
        paired_at: phone.paired_at,
    }).collect();
    if let Some(link) = &relay {
        phones.extend(link.phones());
    }
    ComputerInfo {
        running: true,
        url: address.map(|address| format!("http://{address}:{port}/")),
        address: address.map(|address| address.to_string()),
        port: Some(port),
        code: code.as_ref().map(|code| code.digits.clone()),
        code_expires_in_seconds: code.map(|code| (code.expires - now).as_secs()),
        relay_connected: Some(relay.is_some_and(|link| link.connected())),
        phones,
    }
}

impl ComputerInfo {
    fn stopped() -> Self {
        Self {
            running: false,
            url: None,
            address: None,
            port: None,
            code: None,
            code_expires_in_seconds: None,
            relay_connected: None,
            phones: Vec::new(),
        }
    }
}

fn computer_name() -> String {
    std::env::var("COMPUTERNAME")
        .or_else(|_| std::env::var("HOSTNAME"))
        .ok()
        .map(|name| name.trim().to_owned())
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| "Computer".to_string())
}

fn assets_of(app: &AppHandle) -> Arc<dyn Fn(String) -> Option<BundleFile> + Send + Sync> {
    let resolver = app.asset_resolver();
    Arc::new(move |path| {
        resolver.get(path).map(|asset| BundleFile {
            bytes: asset.bytes,
            mime_type: asset.mime_type,
            csp_header: asset.csp_header,
        })
    })
}

fn notify_with(app: &AppHandle) -> Arc<dyn Fn() + Send + Sync> {
    let app = app.clone();
    Arc::new(move || {
        let _ = app.emit("computer-changed", ());
    })
}

async fn listen() -> Result<(TcpListener, u16), String> {
    for port in [PREFERRED_PORT, 0] {
        if let Ok(listener) = TcpListener::bind(SocketAddrV4::new(Ipv4Addr::UNSPECIFIED, port)).await {
            let port = listener.local_addr().map_err(|_| COULD_NOT_START.to_string())?.port();
            return Ok((listener, port));
        }
    }
    Err(COULD_NOT_START.to_string())
}

/// Ends the task when dropped, on every way out of the scope, an abort included.
struct AbortOnDrop(tauri::async_runtime::JoinHandle<()>);

impl Drop for AbortOnDrop {
    fn drop(&mut self) {
        self.0.abort();
    }
}

fn serve(
    listener: TcpListener,
    shared: Arc<Shared>,
    mut stopped: watch::Receiver<bool>,
) -> tauri::async_runtime::JoinHandle<()> {
    tauri::async_runtime::spawn(async move {
        // Without the guard, an aborted server would leave its sweeper running until exit.
        let _sweeper = AbortOnDrop(tauri::async_runtime::spawn(sweep(shared.clone())));
        let app = router(shared).into_make_service_with_connect_info::<SocketAddr>();
        let _ = axum::serve(listener, app)
            .with_graceful_shutdown(async move {
                let _ = stopped.changed().await;
            })
            .await;
    })
}

fn router(shared: Arc<Shared>) -> Router {
    Router::new()
        .route("/", get(serve_app))
        .route("/__tandem/status", get(status))
        .route("/__tandem/pair", post(pair).delete(unpair))
        .route("/__tandem/streams", post(start_stream))
        .route("/__tandem/streams/{id}", get(stream_status).delete(stream_stop))
        .route("/__tandem/streams/{id}/media", any(media))
        // No CORS headers anywhere: a page on another origin may neither read nor write here.
        .route("/__tandem/{*rest}", any(missing))
        .route("/{*path}", get(asset))
        // Bodies are cut at this size before any handler runs, token or not.
        .layer(axum::extract::DefaultBodyLimit::max(MAX_BODY_BYTES))
        // Only a page opened by the computer's address may talk to it. A name in `Host` is how
        // another site's page would become same-origin with this one (DNS rebinding).
        .layer(axum::middleware::from_fn(address_only))
        .with_state(shared)
}

async fn address_only(request: axum::extract::Request, next: axum::middleware::Next) -> Response {
    let host = request.headers().get(header::HOST)
        .and_then(|value| value.to_str().ok())
        .unwrap_or_default();
    let name = host.rsplit_once(':').map_or(host, |(name, _)| name).trim_matches(['[', ']']);
    if name.parse::<IpAddr>().is_ok() || name.eq_ignore_ascii_case("localhost") {
        next.run(request).await
    } else {
        refused(StatusCode::FORBIDDEN, NOT_BY_NAME)
    }
}

async fn sweep(shared: Arc<Shared>) {
    let mut ticks = tokio::time::interval(SWEEP_INTERVAL);
    loop {
        ticks.tick().await;
        let now = Instant::now();
        let idle: Vec<String> = shared.streams.lock().unwrap()
            .open
            .iter()
            .filter(|(_, stream)| now.duration_since(stream.seen) > IDLE_LIMIT)
            .map(|(id, _)| id.clone())
            .collect();
        for id in idle {
            end_stream(&shared, &id, None).await;
        }
    }
}

async fn stop_all(shared: &Shared) {
    let ids: Vec<String> = shared.streams.lock().unwrap().open.keys().cloned().collect();
    for id in ids {
        end_stream(shared, &id, None).await;
    }
}

/// Removes the stream, ends its media requests and releases the torrent lease. With an owner,
/// only that phone's stream matches.
async fn end_stream(shared: &Shared, id: &str, owner: Option<&str>) -> bool {
    let stream = {
        let mut streams = shared.streams.lock().unwrap();
        match streams.open.get(id) {
            Some(stream) if owner.is_none_or(|token| same_secret(&stream.phone, token)) => {
                streams.open.remove(id)
            }
            _ => None,
        }
    };
    let Some(stream) = stream else {
        return false;
    };
    let _ = stream.proxy.cancel.send(true);
    if let Some(torrents) = &shared.torrents {
        let _ = torrents.stop(&stream.lease).await;
    }
    true
}

async fn release(torrents: &TorrentAccess, lease: &str) {
    let _ = torrents.stop(lease).await;
}

/// The steps `torrent_start` runs for the desktop player, ending in a stream the phone reads.
/// Every failure releases the lease it took, and a closing server releases its own.
async fn open_stream(
    shared: &Shared,
    torrents: &TorrentAccess,
    phone: &str,
    request: StreamRequest,
) -> Result<(String, usize, BrowserInfo), String> {
    let pairings = shared.pairings.clone();
    open_stream_with(shared, torrents, phone, request, None, &move |token: &str| {
        pairings.lock().unwrap().iter().any(|known| same_secret(&known.token, token))
    })
    .await
}

/// [`open_stream`] for a phone of another list, under an id the caller chose: the relay names
/// its streams, and pairs its phones by its own id. `paired` vouches for the owner when the
/// engine is done, under the same lock as the insert.
async fn open_stream_with(
    shared: &Shared,
    torrents: &TorrentAccess,
    phone: &str,
    request: StreamRequest,
    wanted: Option<&str>,
    paired: &(dyn Fn(&str) -> bool + Send + Sync),
) -> Result<(String, usize, BrowserInfo), String> {
    let opened = torrents.open(&request.magnet).await?;
    let lease = opened.id;
    let file = match browser::pick(&opened.files, request.file_idx, request.filename.as_deref()) {
        Ok(file) => file,
        Err(message) => {
            release(torrents, &lease).await;
            return Err(message.to_string());
        }
    };
    let activated = match torrents.activate(&lease, file).await {
        Ok(activated) => activated,
        Err(message) => {
            release(torrents, &lease).await;
            return Err(message);
        }
    };
    let selection = browser::choose(&activated.base_url, &activated.files, file, |files| {
        torrents.select(&lease, files)
    }).await;
    let (file, browser) = match selection {
        Ok(result) => result,
        Err(message) => {
            release(torrents, &lease).await;
            return Err(message);
        }
    };
    let id = wanted.map(str::to_owned).unwrap_or_else(|| Uuid::new_v4().simple().to_string());
    let proxy = match lan_media::proxy(&format!("{}/stream/{file}", activated.base_url), id.clone()) {
        Ok(proxy) => proxy,
        Err(message) => {
            release(torrents, &lease).await;
            return Err(message);
        }
    };
    {
        let mut streams = shared.streams.lock().unwrap();
        // Under the same lock as the insert, so a server that is stopping, or a phone forgotten
        // while the engine worked, never ends up with a stream nobody would sweep.
        let still_paired = paired(phone);
        let refused = if shared.closing.load(Ordering::SeqCst) {
            Some("The computer server is stopping. Play the source again.")
        } else if !still_paired {
            Some(UNKNOWN_PHONE)
        } else {
            None
        };
        if let Some(message) = refused {
            drop(streams);
            release(torrents, &lease).await;
            return Err(message.to_string());
        }
        streams.open.insert(id.clone(), Stream {
            phone: phone.to_owned(),
            browser,
            lease,
            proxy,
            seen: Instant::now(),
        });
    }
    Ok((id, file, browser))
}

impl TorrentAccess {
    async fn runtime(&self) -> Result<Arc<torrent::TorrentRuntime>, String> {
        let state = self.app.state::<torrent::TorrentEngineState>();
        torrent::engine(&self.app, &state).await
    }

    async fn open(&self, magnet: &str) -> Result<torrent::TorrentSessionResponse, String> {
        torrent::open(&self.runtime().await?, magnet, 0, None).await
    }

    async fn activate(
        &self,
        lease: &str,
        file: usize,
    ) -> Result<torrent::TorrentSessionResponse, String> {
        torrent::activate(&self.runtime().await?, file, Some(lease), 0).await
    }

    async fn select(&self, lease: &str, files: Vec<usize>) -> Result<(), String> {
        let id = lease.parse().map_err(|_| "The torrent session is invalid.".to_string())?;
        torrent::select_files(&self.runtime().await?, id, files).await
    }

    async fn status(&self, lease: &str) -> Result<torrent::TorrentStatusResponse, String> {
        torrent::status(&self.runtime().await?, lease).await
    }

    async fn stop(&self, lease: &str) -> Result<(), String> {
        torrent::stop(&self.runtime().await?, lease).await
    }
}

impl Shared {
    fn phone(&self, token: &str) -> Option<Phone> {
        self.pairings.lock().unwrap()
            .iter()
            .find(|phone| same_secret(&phone.token, token))
            .cloned()
    }

}

/// Writes the given list where the next start reads it. Callers change the list and write it
/// under the pairings lock, so two changes can never interleave their writes.
fn write_pairings(shared: &Shared, phones: &[Phone]) -> Result<(), String> {
    let Some(path) = &shared.pairing_file else {
        return Ok(());
    };
    let body = serde_json::to_vec_pretty(&PairingFile { phones: phones.to_vec() })
        .map_err(|_| COULD_NOT_SAVE.to_string())?;
    write_new(path, &body)
}

/// The phone that paired asks to be forgotten: its token goes from memory and from the file
/// together. If the file cannot be written, the token stays, on both sides. False when the
/// token was not paired.
fn revoke(shared: &Shared, token: &str) -> Result<bool, String> {
    let mut pairings = shared.pairings.lock().unwrap();
    let Some(at) = pairings.iter().position(|phone| same_secret(&phone.token, token)) else {
        return Ok(false);
    };
    let previous = pairings.clone();
    pairings.remove(at);
    if let Err(message) = write_pairings(shared, &pairings) {
        *pairings = previous;
        return Err(message);
    }
    Ok(true)
}

/// Drops every token from memory and from the file together. If the file cannot be written,
/// the tokens stay, on both sides.
fn forget_all(shared: &Shared) -> Result<(), String> {
    let mut pairings = shared.pairings.lock().unwrap();
    let previous = std::mem::take(&mut *pairings);
    if let Err(message) = write_pairings(shared, &pairings) {
        *pairings = previous;
        return Err(message);
    }
    Ok(())
}

fn pairing_path(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map(|dir| dir.join(PAIRING_FILE))
        .map_err(|_| "Tandem could not find its data folder.".to_string())
}

/// Tokens survive restarts, so a phone pairs once per computer. A file that is missing or damaged
/// leaves the given list as it is: empty on a fresh launch, this session's phones after a stop and
/// start. The next save writes a whole file again.
fn read_pairings(path: &FsPath, slot: &Mutex<Vec<Phone>>) {
    let Ok(text) = std::fs::read_to_string(path) else {
        return;
    };
    let Ok(saved) = serde_json::from_str::<PairingFile>(&text) else {
        return;
    };
    *slot.lock().unwrap() = saved.phones.into_iter()
        .filter(|phone| valid_token(&phone.token))
        .take(MAX_PHONES)
        .collect();
}

/// Writes the whole file before it replaces the old one, so a crash cannot leave it half done.
fn write_new(path: &FsPath, body: &[u8]) -> Result<(), String> {
    let temporary = path.with_extension("json.tmp");
    let write = || -> std::io::Result<()> {
        // Nothing else of the app needs this folder, so on a fresh install it does not exist yet.
        if let Some(folder) = path.parent() {
            std::fs::create_dir_all(folder)?;
        }
        let mut file = std::fs::File::create(&temporary)?;
        file.write_all(body)?;
        file.sync_all()?;
        // Closed before the rename, so no platform has to move a file that is still open.
        drop(file);
        std::fs::rename(&temporary, path)
    };
    write().map_err(|_| COULD_NOT_SAVE.to_string())
}

fn valid_token(token: &str) -> bool {
    (16..=128).contains(&token.len()) && token.bytes().all(|byte| byte.is_ascii_alphanumeric())
}

fn new_token() -> String {
    Uuid::new_v4().simple().to_string()
}

/// Compares two secrets without stopping at the first difference.
fn same_secret(left: &str, right: &str) -> bool {
    left.len() == right.len()
        && left.bytes().zip(right.bytes()).fold(0u8, |diff, (a, b)| diff | (a ^ b)) == 0
}

impl PairingCode {
    /// Six digits from the operating system's random source, without a modulo bias worth naming.
    fn generate(now: Instant) -> Self {
        Self {
            digits: format!("{:06}", Uuid::new_v4().as_u128() % 1_000_000),
            expires: now + CODE_TTL,
        }
    }

    fn matches(&self, digits: &str, now: Instant) -> bool {
        self.expires > now && same_secret(&self.digits, digits)
    }
}

impl Limiter {
    /// Records one attempt from `peer` and says whether it may be judged.
    fn admit(&self, peer: IpAddr, now: Instant) -> bool {
        let mut attempts = self.attempts.lock().unwrap();
        let history = attempts.entry(peer).or_default();
        while history.front().is_some_and(|at| now.duration_since(*at) > ATTEMPT_WINDOW) {
            history.pop_front();
        }
        if history.len() >= MAX_ATTEMPTS {
            return false;
        }
        history.push_back(now);
        true
    }

    fn forget(&self, peer: IpAddr) {
        self.attempts.lock().unwrap().remove(&peer);
    }
}

/// Mirrors `pickFile` in `src/core/sources/fileSelection.ts`. An explicit addon index wins; a
/// missing one resolves to the largest plausible video instead of silently becoming file 0.
pub(crate) fn pick_file(
    files: &[torrent::TorrentFileResponse],
    requested: Option<usize>,
    requested_name: Option<&str>,
) -> Option<usize> {
    if files.is_empty() {
        return None;
    }
    let playable = |file: &torrent::TorrentFileResponse| file.length > 0 && !file.is_pad;
    if let Some(index) = requested {
        if let Some(file) = files.iter().find(|file| file.index == index && playable(file)) {
            return Some(file.index);
        }
    }
    if let Some(name) = requested_name.map(str::trim).filter(|name| !name.is_empty()) {
        let needle = name.to_lowercase();
        let named = |file: &torrent::TorrentFileResponse| {
            file.name.to_lowercase() == needle
                || file.path.to_lowercase() == needle
                || base_name(&file.path).to_lowercase() == needle
        };
        let exact: Vec<&torrent::TorrentFileResponse> = files.iter().filter(|file| playable(file) && named(file)).collect();
        if let Some(file) = largest(exact) {
            return Some(file.index);
        }
        if needle.chars().count() >= 3 {
            let contains: Vec<&torrent::TorrentFileResponse> = files.iter().filter(|file| {
                playable(file)
                    && (file.name.to_lowercase().contains(&needle) || file.path.to_lowercase().contains(&needle))
            }).collect();
            if let Some(file) = largest(contains) {
                return Some(file.index);
            }
        }
    }
    let candidates: Vec<&torrent::TorrentFileResponse> = files.iter().filter(|file| playable(file)).collect();
    if candidates.is_empty() {
        return None;
    }
    let videos: Vec<&torrent::TorrentFileResponse> = candidates.iter()
        .filter(|file| is_video(&file.path) || is_video(&file.name))
        .map(|file| *file)
        .collect();
    let preferred: Vec<&torrent::TorrentFileResponse> = videos.iter()
        .filter(|file| !looks_like_sample(&file.path))
        .map(|file| *file)
        .collect();
    let pool = if !preferred.is_empty() { preferred } else if !videos.is_empty() { videos } else { candidates };
    largest(pool).map(|file| file.index)
}

/// The largest file, the first one when two are the same size, as in the TypeScript port.
fn largest<'a>(
    files: impl IntoIterator<Item = &'a torrent::TorrentFileResponse>,
) -> Option<&'a torrent::TorrentFileResponse> {
    let mut best: Option<&torrent::TorrentFileResponse> = None;
    for file in files {
        if best.is_none_or(|current| file.length > current.length) {
            best = Some(file);
        }
    }
    best
}

fn is_video(name: &str) -> bool {
    let Some(dot) = name.rfind('.') else {
        return false;
    };
    VIDEO_EXTENSIONS.contains(&name[dot + 1..].to_lowercase().as_str())
}

fn looks_like_sample(path: &str) -> bool {
    let lower = path.to_lowercase();
    lower.contains("sample") || lower.contains("trailer")
}

fn base_name(path: &str) -> &str {
    let after_slash = path.rsplit_once('/').map_or(path, |(_, after)| after);
    after_slash.rsplit_once('\\').map_or(after_slash, |(_, after)| after)
}

/// Puts the marker the phone's app looks for before `</head>`, leaving the bundle in the
/// binary untouched.
fn with_boot(html: &[u8], version: &str) -> Vec<u8> {
    let text = String::from_utf8_lossy(html);
    if text.contains(BOOT_ID) {
        return text.into_owned().into_bytes();
    }
    let boot = format!(
        "<script type=\"application/json\" id=\"{BOOT_ID}\">{}</script>",
        serde_json::json!({ "version": version })
    );
    let Some(at) = closing_head(&text) else {
        return format!("{text}{boot}").into_bytes();
    };
    format!("{}{boot}{}", &text[..at], &text[at..]).into_bytes()
}

fn closing_head(html: &str) -> Option<usize> {
    html.as_bytes().windows(7).rposition(|window| window.eq_ignore_ascii_case(b"</head>"))
}

fn asset_response(asset: BundleFile, immutable: bool, version: &str) -> Response {
    let html = asset.mime_type.starts_with("text/html");
    let body = if html { with_boot(&asset.bytes, version) } else { asset.bytes };
    let mut response = Response::new(Body::from(body));
    let headers = response.headers_mut();
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_str(&asset.mime_type).unwrap_or_else(|_| HeaderValue::from_static("application/octet-stream")),
    );
    headers.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static(if immutable { "public, max-age=31536000, immutable" } else { "no-cache" }),
    );
    headers.insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    // The page's address is this computer's; addon and catalog servers have no use for it.
    headers.insert(header::REFERRER_POLICY, HeaderValue::from_static("no-referrer"));
    // Only HTML assets carry the app's policy; it is in the markup as well, in release builds.
    if let Some(csp) = asset.csp_header.filter(|_| html) {
        if let Ok(value) = HeaderValue::from_str(&csp) {
            headers.insert(header::CONTENT_SECURITY_POLICY, value);
        }
    }
    response
}

fn json(status: StatusCode, value: impl Serialize) -> Response {
    let body = serde_json::to_vec(&value).unwrap_or_else(|_| b"{}".to_vec());
    (
        status,
        [(header::CONTENT_TYPE, HeaderValue::from_static("application/json; charset=utf-8"))],
        body,
    ).into_response()
}

fn refused(status: StatusCode, message: &str) -> Response {
    json(status, serde_json::json!({ "message": message }))
}

/// The bearer token of the caller, when it has the shape the server issues.
fn bearer(headers: &HeaderMap) -> Option<String> {
    let value = headers.get(header::AUTHORIZATION)?.to_str().ok()?;
    let token = value.strip_prefix("Bearer ")?;
    (token.len() <= 256 && token.bytes().all(|byte| byte.is_ascii_graphic())).then(|| token.to_owned())
}

/// A paired phone, or the response that refuses the request.
fn authorize(shared: &Shared, headers: &HeaderMap) -> Result<Phone, Response> {
    let Some(token) = bearer(headers) else {
        return Err(refused(StatusCode::UNAUTHORIZED, UNPAIRED));
    };
    shared.phone(&token).ok_or_else(|| refused(StatusCode::UNAUTHORIZED, UNKNOWN_PHONE))
}

fn is_json(headers: &HeaderMap) -> bool {
    headers.get(header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.split(';').next())
        .is_some_and(|value| value.trim().eq_ignore_ascii_case("application/json"))
}

async fn serve_app(AxumState(shared): AxumState<Arc<Shared>>) -> Response {
    match (shared.assets)("/index.html".to_owned()) {
        Some(asset) => asset_response(asset, false, shared.version),
        None => refused(StatusCode::NOT_FOUND, "The app bundle is missing from this build."),
    }
}

async fn asset(AxumState(shared): AxumState<Arc<Shared>>, Path(path): Path<String>) -> Response {
    // Only files of the bundle, by name: a parent step never reaches the resolver.
    if path.split(['/', '\\']).any(|segment| segment.contains("..")) {
        return StatusCode::NOT_FOUND.into_response();
    }
    // Vite hashes what it puts under `assets/`; nothing else may be cached for long.
    let immutable = path.starts_with("assets/");
    match (shared.assets)(format!("/{path}")) {
        Some(asset) => asset_response(asset, immutable, shared.version),
        None => StatusCode::NOT_FOUND.into_response(),
    }
}

async fn missing() -> Response {
    refused(StatusCode::NOT_FOUND, "There is no such route on this computer.")
}

async fn status(AxumState(shared): AxumState<Arc<Shared>>, headers: HeaderMap) -> Response {
    let paired = match bearer(&headers) {
        None => false,
        Some(token) => match shared.phone(&token) {
            Some(_) => true,
            None => return refused(StatusCode::UNAUTHORIZED, UNKNOWN_PHONE),
        },
    };
    json(StatusCode::OK, serde_json::json!({
        "version": shared.version,
        "computer": shared.computer,
        "paired": paired,
    }))
}

async fn pair(
    AxumState(shared): AxumState<Arc<Shared>>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    if !is_json(&headers) {
        return refused(StatusCode::UNSUPPORTED_MEDIA_TYPE, "Send the pairing code as JSON.");
    }
    let Ok(request) = serde_json::from_slice::<PairRequest>(&body) else {
        return refused(StatusCode::BAD_REQUEST, "The pairing request was not understood.");
    };
    if !shared.attempts.admit(peer.ip(), Instant::now()) {
        return refused(StatusCode::TOO_MANY_REQUESTS, TOO_MANY_CODES);
    }
    let digits = request.code.trim();
    if digits.len() != 6 || !digits.bytes().all(|byte| byte.is_ascii_digit()) {
        return refused(StatusCode::BAD_REQUEST, WRONG_CODE);
    }
    let phone = Phone {
        token: new_token(),
        name: device_name(request.name.as_deref()),
        paired_at: unix_millis(),
    };
    // The code, the list and the file change under one lock, so two phones pairing at once, or
    // a phone and "Forget all phones", cannot interleave. A full list refuses before the code
    // is spent.
    {
        let mut pairings = shared.pairings.lock().unwrap();
        if pairings.len() >= MAX_PHONES {
            return refused(StatusCode::CONFLICT, TOO_MANY_PHONES);
        }
        let spent = {
            let mut code = shared.code.lock().unwrap();
            match code.as_ref() {
                Some(current) if current.matches(digits, Instant::now()) => code.take(),
                _ => None,
            }
        };
        if spent.is_none() {
            return refused(StatusCode::BAD_REQUEST, WRONG_CODE);
        }
        pairings.push(phone.clone());
        if let Err(message) = write_pairings(&shared, &pairings) {
            pairings.pop();
            // The code goes back unless a new one was made meanwhile, so the phone can pair
            // again once the disk lets it.
            let mut code = shared.code.lock().unwrap();
            if code.is_none() {
                *code = spent;
            }
            return refused(StatusCode::INTERNAL_SERVER_ERROR, &message);
        }
        // One code, two ways in: the relay must not accept it as well.
        if let Some(link) = shared.relay.lock().unwrap().clone() {
            link.clear_code();
        }
    }
    // A phone that paired has proven it is not guessing.
    shared.attempts.forget(peer.ip());
    (shared.notify)();
    json(StatusCode::OK, serde_json::json!({ "token": phone.token, "computer": shared.computer }))
}

fn unix_millis() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |since| since.as_millis() as u64)
}

/// What the desktop's "Paired phones" list shows: a label the phone sends, never a hostname.
fn device_name(raw: Option<&str>) -> String {
    let cleaned: String = raw.unwrap_or_default().trim().chars().filter(|c| !c.is_control()).take(24).collect();
    if cleaned.is_empty() { "Phone".to_owned() } else { cleaned }
}

async fn start_stream(
    AxumState(shared): AxumState<Arc<Shared>>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    let phone = match authorize(&shared, &headers) {
        Ok(phone) => phone,
        Err(response) => return response,
    };
    if !is_json(&headers) {
        return refused(StatusCode::UNSUPPORTED_MEDIA_TYPE, "Send the stream request as JSON.");
    }
    let Ok(request) = serde_json::from_slice::<StreamRequest>(&body) else {
        return refused(StatusCode::BAD_REQUEST, "The stream request was not understood.");
    };
    if request.magnet.trim().is_empty() {
        return refused(StatusCode::BAD_REQUEST, "That source has an invalid info hash.");
    }
    let Some(torrents) = shared.torrents.clone() else {
        return refused(StatusCode::SERVICE_UNAVAILABLE, NO_ENGINE);
    };
    let place = match reserve(&shared, &phone) {
        Ok(place) => place,
        Err(response) => return response,
    };
    // The engine may take a minute per step. The work runs on its own even if the phone leaves
    // halfway, so a lease is always either delivered or released.
    let (done, result) = tokio::sync::oneshot::channel();
    let opened = shared.clone();
    tauri::async_runtime::spawn(async move {
        // Holds the place taken above until this task ends, however it ends.
        let _place = place;
        let outcome = open_stream(&opened, &torrents, &phone.token, request).await;
        let started = outcome.as_ref().ok().map(|(id, _, _)| id.clone());
        if done.send(outcome).is_err() {
            // The phone left before the answer: nothing will ever ask for this stream.
            if let Some(id) = started {
                end_stream(&opened, &id, Some(&phone.token)).await;
            }
        }
    });
    match result.await {
        Ok(Ok((id, file, browser))) => json(StatusCode::CREATED, browser.fields(serde_json::json!({
            // Relative, so the phone reads from the very address it opened the page on.
            "id": id,
            "url": format!("/__tandem/streams/{id}/media"),
            "fileIdx": file,
        }))),
        Ok(Err(message)) => refused(StatusCode::UNPROCESSABLE_ENTITY, &message),
        Err(_) => refused(StatusCode::SERVICE_UNAVAILABLE, "The stream could not start."),
    }
}

async fn stream_status(
    AxumState(shared): AxumState<Arc<Shared>>,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> Response {
    let phone = match authorize(&shared, &headers) {
        Ok(phone) => phone,
        Err(response) => return response,
    };
    let (lease, browser) = {
        let mut streams = shared.streams.lock().unwrap();
        match streams.open.get_mut(&id) {
            Some(stream) if same_secret(&stream.phone, &phone.token) => {
                stream.seen = Instant::now();
                (stream.lease.clone(), stream.browser)
            }
            _ => return refused(StatusCode::NOT_FOUND, STREAM_ENDED),
        }
    };
    let Some(torrents) = shared.torrents.as_ref() else {
        return refused(StatusCode::SERVICE_UNAVAILABLE, NO_ENGINE);
    };
    match torrents.status(&lease).await {
        Ok(status) => json(StatusCode::OK, serde_json::json!({ "status": browser.fields(serde_json::json!(status)) })),
        Err(message) => {
            // The engine lost the lease; the phone is told to play the source again.
            end_stream(&shared, &id, Some(&phone.token)).await;
            refused(StatusCode::GONE, &message)
        }
    }
}

/// `DELETE /__tandem/pair`: a phone ends its own pairing.
async fn unpair(AxumState(shared): AxumState<Arc<Shared>>, headers: HeaderMap) -> Response {
    let phone = match authorize(&shared, &headers) {
        Ok(phone) => phone,
        Err(response) => return response,
    };
    match revoke(&shared, &phone.token) {
        Ok(true) => {
            // Its streams end with its pairing.
            let ids: Vec<String> = shared.streams.lock().unwrap().open.iter()
                .filter(|(_, stream)| same_secret(&stream.phone, &phone.token))
                .map(|(id, _)| id.clone())
                .collect();
            for id in ids {
                end_stream(&shared, &id, Some(&phone.token)).await;
            }
            (shared.notify)();
            StatusCode::NO_CONTENT.into_response()
        }
        Ok(false) => StatusCode::NO_CONTENT.into_response(),
        Err(message) => refused(StatusCode::INTERNAL_SERVER_ERROR, &message),
    }
}

async fn stream_stop(
    AxumState(shared): AxumState<Arc<Shared>>,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> Response {
    let phone = match authorize(&shared, &headers) {
        Ok(phone) => phone,
        Err(response) => return response,
    };
    if end_stream(&shared, &id, Some(&phone.token)).await {
        StatusCode::NO_CONTENT.into_response()
    } else {
        StatusCode::NOT_FOUND.into_response()
    }
}

/// No token here: the id in the path is the capability, and only its phone was told it.
async fn media(
    AxumState(shared): AxumState<Arc<Shared>>,
    Path(id): Path<String>,
    method: Method,
    headers: HeaderMap,
) -> Response {
    let route = {
        let mut streams = shared.streams.lock().unwrap();
        match streams.open.get_mut(&id) {
            Some(stream) => {
                // A reading video element counts as being watched, like a status request.
                if method == Method::GET {
                    stream.seen = Instant::now();
                }
                Some((stream.proxy.route.clone(), stream.browser.mime))
            }
            None => None,
        }
    };
    match route {
        Some((route, mime)) => {
            let mut response = lan_media::forward(route, &id, method, headers).await;
            if response.status().is_success() {
                if let Some(mime) = mime {
                    response.headers_mut().insert(header::CONTENT_TYPE, HeaderValue::from_static(mime));
                }
            }
            response
        }
        None => StatusCode::NOT_FOUND.into_response(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tauri::async_runtime::JoinHandle;

    fn file(index: usize, path: &str, length: u64, is_pad: bool) -> torrent::TorrentFileResponse {
        torrent::TorrentFileResponse {
            index,
            name: base_name(path).to_owned(),
            path: path.to_owned(),
            length,
            is_pad,
        }
    }

    fn movie() -> Vec<torrent::TorrentFileResponse> {
        vec![
            file(0, "Movie/readme.txt", 1_000, false),
            file(1, "Movie/Movie.sample.mkv", 5_000, false),
            file(2, "Movie/Movie.mkv", 100_000, false),
            file(3, "Movie/Movie.en.srt", 2_000, false),
            file(4, "Movie/pad", 0, true),
        ]
    }

    #[test]
    fn file_selection_matches_the_player_engine() {
        // The cases of src/core/sources/fileSelection.test.ts, in the same order.
        assert_eq!(pick_file(&movie(), None, None), Some(2));
        assert_eq!(pick_file(&movie(), Some(1), None), Some(1));
        assert_eq!(pick_file(&movie(), Some(3), None), Some(3));
        assert_eq!(pick_file(&movie(), Some(99), None), Some(2));
        assert_eq!(pick_file(&movie(), None, Some("Movie.en.srt")), Some(3));
        assert_eq!(pick_file(&movie(), None, Some("sample")), Some(1));
        let archives = [file(0, "a.bin", 10, false), file(1, "b.bin", 20, false)];
        assert_eq!(pick_file(&archives, None, None), Some(1));
        assert_eq!(pick_file(&[], None, None), None);
        assert_eq!(pick_file(&[file(0, "pad", 4, true)], None, None), None);
        assert!(is_video("Movie.MKV"));
        assert!(is_video("episode.m2ts"));
        assert!(!is_video("subtitles.srt"));
        assert!(!is_video("no-extension"));
        assert_eq!(base_name("a/b\\c.txt"), "c.txt");
    }

    #[test]
    fn the_first_of_two_equal_sizes_wins_like_the_javascript_port() {
        let tie = [file(0, "a.mkv", 10, false), file(1, "b.mkv", 10, false)];
        assert_eq!(pick_file(&tie, None, None), Some(0));
    }

    #[test]
    fn pairing_codes_are_six_digits_single_use_and_expire() {
        for _ in 0..50 {
            let now = Instant::now();
            let code = PairingCode::generate(now);
            assert_eq!(code.digits.len(), 6);
            assert!(code.digits.bytes().all(|byte| byte.is_ascii_digit()));
            assert!(code.matches(&code.digits, now));
            assert!(!code.matches(&code.digits, now + CODE_TTL));
            assert!(code.matches("000000", now) == (code.digits == "000000"));
        }
    }

    #[test]
    fn secrets_compare_whole_and_only_issued_tokens_are_kept() {
        assert!(same_secret("abc", "abc"));
        assert!(!same_secret("abc", "abd"));
        assert!(!same_secret("abc", "ab"));
        assert!(valid_token(&new_token()));
        assert!(!valid_token("short"));
        assert!(!valid_token("has a space in it, so it is long enough"));
    }

    #[test]
    fn wrong_codes_are_limited_per_phone_and_forgiven_after_a_minute() {
        let limiter = Limiter::default();
        let phone: IpAddr = "192.168.1.20".parse().unwrap();
        let other: IpAddr = "192.168.1.21".parse().unwrap();
        let start = Instant::now();
        for _ in 0..MAX_ATTEMPTS {
            assert!(limiter.admit(phone, start));
        }
        assert!(!limiter.admit(phone, start));
        // Another phone is not held back by it.
        assert!(limiter.admit(other, start));
        // The window has moved on.
        assert!(limiter.admit(phone, start + ATTEMPT_WINDOW + Duration::from_secs(1)));
        limiter.forget(other);
        assert!(limiter.admit(other, start));
    }

    #[test]
    fn the_boot_block_is_inserted_once_before_the_head_closes() {
        let html = b"<!doctype html><html><head><meta charset=\"utf-8\"><title>T</title></head><body></body></html>";
        let marked = String::from_utf8(with_boot(html, "0.1.3")).unwrap();
        assert!(marked.ends_with("<script type=\"application/json\" id=\"tandem-computer\">{\"version\":\"0.1.3\"}</script></head><body></body></html>"));
        // Marking twice changes nothing.
        assert_eq!(with_boot(marked.as_bytes(), "0.1.3"), marked.into_bytes());
        let upper = String::from_utf8(with_boot(b"<HTML><HEAD></HEAD></HTML>", "1")).unwrap();
        assert!(upper.ends_with("{\"version\":\"1\"}</script></HEAD></HTML>"));
        let bare = String::from_utf8(with_boot(b"<html>no head", "1")).unwrap();
        assert!(bare.ends_with("no head<script type=\"application/json\" id=\"tandem-computer\">{\"version\":\"1\"}</script>"));
    }

    #[test]
    fn pairings_round_trip_through_the_file() {
        // Nothing created this folder: on a fresh install the app data folder is missing too.
        let dir = std::env::temp_dir().join(format!("tandem-computer-test-{}", Uuid::new_v4()));
        let path = dir.join("data").join(PAIRING_FILE);
        assert!(!path.parent().unwrap().exists());
        // Nothing saved yet: empty, not an error.
        let fresh = Mutex::new(Vec::new());
        read_pairings(&path, &fresh);
        assert!(fresh.lock().unwrap().is_empty());
        let phones = vec![Phone { token: new_token(), name: "iPhone".to_owned(), paired_at: 7 }];
        write_new(&path, &serde_json::to_vec(&PairingFile { phones: phones.clone() }).unwrap()).unwrap();
        assert!(path.exists(), "the folder is made on the way");
        read_pairings(&path, &fresh);
        assert_eq!(fresh.lock().unwrap()[0].name, "iPhone");
        assert_eq!(fresh.lock().unwrap()[0].paired_at, 7);
        // The temporary file never stays behind.
        assert!(!dir.join("computer-pairing.json.tmp").exists());
        // A damaged file leaves the list it was given: empty on a fresh launch.
        std::fs::write(&path, "{not json").unwrap();
        let after_damage = Mutex::new(Vec::new());
        read_pairings(&path, &after_damage);
        assert!(after_damage.lock().unwrap().is_empty());
        // ... and this session's phones after a stop and start.
        read_pairings(&path, &fresh);
        assert_eq!(fresh.lock().unwrap().len(), 1);
        // Tokens that could not have been issued are dropped.
        std::fs::write(&path, r#"{"phones":[{"token":"x","name":"bad","paired_at":1}]}"#).unwrap();
        read_pairings(&path, &after_damage);
        assert!(after_damage.lock().unwrap().is_empty());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// Answers like a torrent file: `Range: bytes=1-3` gives `bcd`, out of `abcde`. It closes
    /// the connection after every response and says so, as a server that does must.
    async fn fake_torrent_file() -> String {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/torrents/1/stream/0", listener.local_addr().unwrap());
        tauri::async_runtime::spawn(async move {
            while let Ok((mut socket, _)) = listener.accept().await {
                tauri::async_runtime::spawn(async move {
                    use tokio::io::{AsyncReadExt, AsyncWriteExt};
                    let mut request = Vec::new();
                    let mut byte = [0u8; 1];
                    while !request.ends_with(b"\r\n\r\n") && socket.read(&mut byte).await.unwrap_or(0) == 1 {
                        request.push(byte[0]);
                    }
                    let text = String::from_utf8_lossy(&request).to_ascii_lowercase();
                    let ranged = text.contains("range: bytes=1-3");
                    let head = text.starts_with("head");
                    let body = if ranged { "bcd" } else { "abcde" };
                    let response = format!(
                        "HTTP/1.1 {} {}\r\nContent-Type: video/mp4\r\nContent-Length: {}\r\nAccept-Ranges: bytes\r\n{}Connection: close\r\n\r\n",
                        if ranged { 206 } else { 200 },
                        if ranged { "Partial Content" } else { "OK" },
                        body.len(),
                        if ranged { "Content-Range: bytes 1-3/5\r\n" } else { "" },
                    );
                    // One request per connection, and the client is told so up front.
                    let answer = if head { response } else { format!("{response}{body}") };
                    let _ = socket.write_all(answer.as_bytes()).await;
                    let _ = socket.shutdown().await;
                });
            }
        });
        url
    }

    pub(super) struct Server {
        pub(super) shared: Arc<Shared>,
        notified: Arc<Mutex<usize>>,
        client: reqwest::Client,
        pub(super) base: String,
        task: JoinHandle<()>,
    }

    impl Drop for Server {
        fn drop(&mut self) {
            self.task.abort();
        }
    }

    /// The real router and handlers on a loopback port, with a stand-in bundle and no engine.
    pub(super) async fn server() -> Server {
        server_with(None).await
    }

    /// `pairing_file` is where the pairings are saved; a path that cannot be written shows
    /// what the server does when the disk refuses.
    async fn server_with(pairing_file: Option<PathBuf>) -> Server {
        let notified = Arc::new(Mutex::new(0usize));
        let counter = notified.clone();
        let shared = Arc::new(Shared {
            version: "0.1.3",
            computer: "DESKTOP-7".to_owned(),
            // Unknown paths answer `index.html`, as the asset resolver does.
            assets: Arc::new(|path: String| match path.as_str() {
                "/assets/missing.js" => None,
                "/assets/app-abc.js" => Some(BundleFile {
                    bytes: b"console.log(1)".to_vec(),
                    mime_type: "text/javascript".to_owned(),
                    csp_header: None,
                }),
                _ => Some(BundleFile {
                    bytes: b"<!doctype html><html><head><title>T</title></head><body></body></html>".to_vec(),
                    mime_type: "text/html".to_owned(),
                    csp_header: Some("default-src 'self'".to_owned()),
                }),
            }),
            notify: Arc::new(move || {
                *counter.lock().unwrap() += 1;
            }),
            pairings: Arc::new(Mutex::new(Vec::new())),
            pairing_file,
            code: Mutex::new(Some(PairingCode { digits: "123456".to_owned(), expires: Instant::now() + CODE_TTL })),
            attempts: Limiter::default(),
            torrents: None,
            streams: Arc::new(Mutex::new(Streams::default())),
            relay: Mutex::new(None),
            closing: AtomicBool::new(false),
        });
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let serving = shared.clone();
        let task = tauri::async_runtime::spawn(async move {
            let app = router(serving).into_make_service_with_connect_info::<SocketAddr>();
            axum::serve(listener, app).await.unwrap();
        });
        Server { shared, notified, client: reqwest::Client::builder().no_proxy().build().unwrap(), base, task }
    }

    fn authorized(token: &str) -> HeaderMap {
        let mut headers = HeaderMap::new();
        headers.insert(header::AUTHORIZATION, format!("Bearer {token}").parse().unwrap());
        headers
    }

    /// `reqwest` has no JSON support in this build, so the tests send and read it by hand.
    trait JsonBody {
        fn json(self, value: &serde_json::Value) -> Self;
    }

    impl JsonBody for reqwest::RequestBuilder {
        fn json(self, value: &serde_json::Value) -> Self {
            self.header(header::CONTENT_TYPE, "application/json").body(value.to_string())
        }
    }

    async fn body(response: reqwest::Response) -> (StatusCode, serde_json::Value) {
        let status = response.status();
        let is_json = response.headers().get(header::CONTENT_TYPE)
            .and_then(|value| value.to_str().ok())
            .is_some_and(|value| value.starts_with("application/json"));
        let value = match (is_json, response.text().await) {
            (true, Ok(text)) => serde_json::from_str(&text).unwrap_or(serde_json::Value::Null),
            _ => serde_json::Value::Null,
        };
        (status, value)
    }

    #[test]
    fn the_server_pairs_a_phone_and_keeps_everything_else_behind_the_token() {
        tauri::async_runtime::block_on(async {
            let server = server().await;
            let client = &server.client;
            let base = &server.base;
            let token_header = authorized("nobody-knows-this-token-00000000");

            // The app page carries the marker, and nothing tells other servers where it lives.
            let page = client.get(format!("{base}/")).send().await.unwrap();
            assert_eq!(page.status(), StatusCode::OK);
            assert_eq!(page.headers().get(header::CONTENT_TYPE).unwrap(), "text/html");
            assert_eq!(page.headers().get(header::REFERRER_POLICY).unwrap(), "no-referrer");
            assert_eq!(page.headers().get("x-content-type-options").unwrap(), "nosniff");
            assert_eq!(page.headers().get(header::CACHE_CONTROL).unwrap(), "no-cache");
            assert_eq!(page.headers().get(header::CONTENT_SECURITY_POLICY).unwrap(), "default-src 'self'");
            let html = page.text().await.unwrap();
            assert!(html.ends_with("id=\"tandem-computer\">{\"version\":\"0.1.3\"}</script></head><body></body></html>"));
            // A route the bundle does not know falls back to the same page.
            let fallback = client.get(format!("{base}/unknown/route")).send().await.unwrap();
            assert!(fallback.text().await.unwrap().contains("id=\"tandem-computer\""));
            // Hashed files may be kept for good; nothing else is.
            let script = client.get(format!("{base}/assets/app-abc.js")).send().await.unwrap();
            assert_eq!(script.status(), StatusCode::OK);
            assert_eq!(script.headers().get(header::CONTENT_TYPE).unwrap(), "text/javascript");
            assert_eq!(script.headers().get(header::CACHE_CONTROL).unwrap(), "public, max-age=31536000, immutable");
            assert_eq!(script.headers().get(header::CONTENT_SECURITY_POLICY), None);
            assert_eq!(client.get(format!("{base}/assets/missing.js")).send().await.unwrap().status(), StatusCode::NOT_FOUND);
            // A parent step never reaches the resolver.
            assert_eq!(client.get(format!("{base}/assets/..%2F..%2Fsecret.txt")).send().await.unwrap().status(), StatusCode::NOT_FOUND);
            let paged = client.get(format!("{base}/index.html")).send().await.unwrap();
            assert_eq!(paged.headers().get(header::CACHE_CONTROL).unwrap(), "no-cache");

            // Without a token the computer says who it is and that this phone is not paired.
            let (status, value) = body(client.get(format!("{base}/__tandem/status")).send().await.unwrap()).await;
            assert_eq!((status, value), (StatusCode::OK, serde_json::json!({
                "version": "0.1.3", "computer": "DESKTOP-7", "paired": false })));
            let unknown = client.get(format!("{base}/__tandem/status")).headers(token_header.clone()).send().await.unwrap();
            assert_eq!(unknown.status(), StatusCode::UNAUTHORIZED);
            assert_eq!(body(unknown).await.1["message"], UNKNOWN_PHONE);
            // Starting a torrent without a token never reaches the engine.
            let stream_request = serde_json::json!({ "magnet": "magnet:?xt=urn:btih:" });
            for headers in [HeaderMap::new(), token_header.clone()] {
                let denied = client.post(format!("{base}/__tandem/streams")).headers(headers)
                    .header(header::CONTENT_TYPE, "application/json").json(&stream_request).send().await.unwrap();
                assert_eq!(denied.status(), StatusCode::UNAUTHORIZED);
            }
            // Cross-origin pages get no CORS answer: a preflight is refused like any other method
            // a route does not serve, so another origin may neither read nor write here.
            let preflight = client.request(Method::OPTIONS, format!("{base}/__tandem/streams"))
                .header("Origin", "https://example.com").header("Access-Control-Request-Method", "POST")
                .send().await.unwrap();
            assert!(preflight.status().is_client_error(), "{}", preflight.status());
            assert_eq!(preflight.headers().get("access-control-allow-origin"), None);
            assert_eq!(preflight.headers().get("access-control-allow-private-network"), None);

            // Pairing needs JSON, the right code, and gives up on a phone that keeps guessing.
            let wrong_shape = client.post(format!("{base}/__tandem/pair")).header(header::CONTENT_TYPE, "text/plain")
                .body(r#"{ "code": "123456" }"#).send().await.unwrap();
            assert_eq!(wrong_shape.status(), StatusCode::UNSUPPORTED_MEDIA_TYPE);
            let unreadable = client.post(format!("{base}/__tandem/pair")).json(&serde_json::json!({ "no": "code" }))
                .send().await.unwrap();
            assert_eq!(unreadable.status(), StatusCode::BAD_REQUEST);
            let wrong = serde_json::json!({ "code": "000000", "name": "iPhone" });
            for _ in 0..MAX_ATTEMPTS {
                let (status, value) = body(client.post(format!("{base}/__tandem/pair")).json(&wrong).send().await.unwrap()).await;
                assert_eq!((status, value.clone()), (StatusCode::BAD_REQUEST, serde_json::json!({ "message": WRONG_CODE })));
            }
            // A spent window refuses even the right code.
            let right = serde_json::json!({ "code": "123456", "name": "iPhone" });
            let locked = client.post(format!("{base}/__tandem/pair")).json(&right).send().await.unwrap();
            assert_eq!(locked.status(), StatusCode::TOO_MANY_REQUESTS);
            assert!(server.shared.pairings.lock().unwrap().is_empty());
            server.shared.attempts.forget(IpAddr::V4(Ipv4Addr::LOCALHOST));
            let (status, paired) = body(client.post(format!("{base}/__tandem/pair")).json(&right).send().await.unwrap()).await;
            assert_eq!(status, StatusCode::OK);
            assert_eq!(paired["computer"], "DESKTOP-7");
            let token = paired["token"].as_str().unwrap().to_owned();
            assert!(valid_token(&token));
            assert_eq!(*server.notified.lock().unwrap(), 1);
            assert_eq!(server.shared.pairings.lock().unwrap()[0].name, "iPhone");
            // The code is spent.
            let spent = client.post(format!("{base}/__tandem/pair")).json(&right).send().await.unwrap();
            assert_eq!(spent.status(), StatusCode::BAD_REQUEST);
            // A phone that gives no name is still listed.
            *server.shared.code.lock().unwrap() = Some(PairingCode { digits: "000000".to_owned(), expires: Instant::now() + CODE_TTL });
            let (..) = body(client.post(format!("{base}/__tandem/pair")).json(&serde_json::json!({ "code": "000000", "name": "  " }))
                .send().await.unwrap()).await;
            assert_eq!(server.shared.pairings.lock().unwrap().last().unwrap().name, "Phone");
            let paired = client.get(format!("{base}/__tandem/status")).headers(authorized(&token)).send().await.unwrap();
            assert_eq!(body(paired).await.1["paired"], true);

            // Past the token, a server without an engine says so, and a bad request is named.
            let owned = authorized(&token);
            let no_engine = client.post(format!("{base}/__tandem/streams")).headers(owned.clone())
                .header(header::CONTENT_TYPE, "application/json").json(&stream_request).send().await.unwrap();
            assert_eq!((no_engine.status().as_u16(), body(no_engine).await.1["message"].clone()), (503, serde_json::json!(NO_ENGINE)));
            let unreadable = client.post(format!("{base}/__tandem/streams")).headers(owned.clone())
                .header(header::CONTENT_TYPE, "application/json").body("{not json").send().await.unwrap();
            assert_eq!(unreadable.status(), StatusCode::BAD_REQUEST);
            let empty = client.post(format!("{base}/__tandem/streams")).headers(owned.clone())
                .header(header::CONTENT_TYPE, "application/json").json(&serde_json::json!({ "magnet": " " }))
                .send().await.unwrap();
            assert_eq!(empty.status(), StatusCode::BAD_REQUEST);
            assert_eq!(client.get(format!("{base}/__tandem/streams/nothing")).headers(owned.clone()).send().await.unwrap().status(), StatusCode::NOT_FOUND);
            assert_eq!(client.get(format!("{base}/__tandem/streams/nothing/media")).send().await.unwrap().status(), StatusCode::NOT_FOUND);
            assert_eq!(client.delete(format!("{base}/__tandem/streams/nothing")).headers(owned.clone()).send().await.unwrap().status(), StatusCode::NOT_FOUND);
            assert_eq!(client.get(format!("{base}/__tandem/no/such/route")).headers(owned.clone()).send().await.unwrap().status(), StatusCode::NOT_FOUND);

            // A stream's media answers byte ranges through the LAN proxy; its id is the key.
            let upstream = fake_torrent_file().await;
            let id = Uuid::new_v4().simple().to_string();
            server.shared.streams.lock().unwrap().open.insert(id.clone(), Stream {
                phone: token.clone(),
                lease: "1".to_owned(),
                browser: BrowserInfo { mime: Some("video/x-matroska"), ..BrowserInfo::default() },
                proxy: lan_media::proxy(&upstream, id.clone()).unwrap(),
                seen: Instant::now(),
            });
            let media = format!("{base}/__tandem/streams/{id}/media");
            let head = client.head(&media).send().await.unwrap();
            assert_eq!(head.status(), StatusCode::OK);
            assert_eq!(head.headers().get(header::CONTENT_LENGTH).unwrap(), "5");
            assert_eq!(head.headers()[header::CONTENT_TYPE], "video/x-matroska");
            let whole = client.get(&media).send().await.unwrap();
            assert_eq!((whole.status(), whole.text().await.unwrap()), (StatusCode::OK, "abcde".to_owned()));
            let part = client.get(&media).header(header::RANGE, "bytes=1-3").send().await.unwrap();
            assert_eq!(part.status(), StatusCode::PARTIAL_CONTENT);
            assert_eq!(part.headers().get(header::CONTENT_RANGE).unwrap(), "bytes 1-3/5");
            assert_eq!(part.headers()[header::CONTENT_TYPE], "video/x-matroska");
            assert_eq!(part.text().await.unwrap(), "bcd");
            assert_eq!(client.post(&media).send().await.unwrap().status(), StatusCode::METHOD_NOT_ALLOWED);
            assert_eq!(client.get(format!("{base}/__tandem/streams/{}/media", "0".repeat(32))).send().await.unwrap().status(), StatusCode::NOT_FOUND);

            // Only the phone that started a stream may follow or end it.
            assert_eq!(client.get(format!("{base}/__tandem/streams/{id}")).headers(token_header).send().await.unwrap().status(), StatusCode::UNAUTHORIZED);
            server.shared.pairings.lock().unwrap().push(Phone { token: "a".repeat(32), name: "Other".to_owned(), paired_at: 8 });
            assert_eq!(client.delete(format!("{base}/__tandem/streams/{id}")).headers(authorized(&"a".repeat(32)))
                .send().await.unwrap().status(), StatusCode::NOT_FOUND);
            assert!(server.shared.streams.lock().unwrap().open.contains_key(&id));

            // With no engine behind it, following a stream is refused and ends it.
            let followed = client.get(format!("{base}/__tandem/streams/{id}")).headers(owned).send().await.unwrap();
            assert_eq!(followed.status(), StatusCode::SERVICE_UNAVAILABLE);
            assert!(end_stream(&server.shared, &id, Some("not-the-owner")).await == false);
            assert!(end_stream(&server.shared, &id, None).await);
            assert!(server.shared.streams.lock().unwrap().open.is_empty());
            assert!(!end_stream(&server.shared, &id, None).await);
            assert_eq!(client.get(&media).send().await.unwrap().status(), StatusCode::NOT_FOUND);
        });
    }

    #[test]
    fn hard_limits_hold_before_any_handler_and_a_full_list_never_spends_a_code() {
        tauri::async_runtime::block_on(async {
            let server = server().await;
            let client = &server.client;
            let base = &server.base;
            let port = base.rsplit(':').next().unwrap().to_owned();

            // Only a page opened by the computer's address may talk to it: a name in `Host` is
            // how another site's page would become same-origin with this one.
            let named = client.get(format!("{base}/__tandem/status")).header(header::HOST, "desktop.example")
                .send().await.unwrap();
            assert_eq!((named.status().as_u16(), body(named).await.1["message"].clone()),
                (403, serde_json::json!(NOT_BY_NAME)));
            for host in ["127.0.0.1".to_owned(), format!("127.0.0.1:{port}"), format!("localhost:{port}"), "[::1]:8988".to_owned()] {
                let answered = client.get(format!("{base}/__tandem/status")).header(header::HOST, &host).send().await.unwrap();
                assert_eq!(answered.status(), StatusCode::OK, "Host {host}");
            }

            // A body is cut at the limit before any handler, or any token, is looked at. The
            // server then closes that connection, since it stopped reading, so these requests
            // get a client of their own: a pooled connection that is closing would fail the
            // request after them, a client-side race that follows any early refusal.
            let throwaway = reqwest::Client::builder().no_proxy().build().unwrap();
            let oversized = throwaway.post(format!("{base}/__tandem/streams")).header(header::CONTENT_TYPE, "application/json")
                .body(vec![b' '; MAX_BODY_BYTES + 1]).send().await.unwrap();
            assert_eq!(oversized.status(), StatusCode::PAYLOAD_TOO_LARGE);
            // A far larger one may be cut off while it is still being written: the server has
            // answered and closed, which this client reports as a broken pipe.
            match throwaway.post(format!("{base}/__tandem/streams")).header(header::CONTENT_TYPE, "application/json")
                .body(vec![b' '; 64 * 1024]).send().await
            {
                Ok(answer) => assert_eq!(answer.status(), StatusCode::PAYLOAD_TOO_LARGE),
                Err(error) => assert!(error.is_request(), "{error}"),
            }

            // A full list refuses before the code is spent, so the same code pairs afterwards.
            *server.shared.pairings.lock().unwrap() = (0..MAX_PHONES)
                .map(|_| Phone { token: new_token(), name: "Phone".to_owned(), paired_at: 1 })
                .collect();
            let pair = |code: &str| {
                client.post(format!("{base}/__tandem/pair")).json(&serde_json::json!({ "code": code, "name": "iPhone" }))
            };
            let full = pair("123456").send().await.unwrap();
            assert_eq!((full.status().as_u16(), body(full).await.1["message"].clone()),
                (409, serde_json::json!(TOO_MANY_PHONES)));
            server.shared.pairings.lock().unwrap().pop();
            assert_eq!(pair("123456").send().await.unwrap().status(), StatusCode::OK);
            assert_eq!(server.shared.pairings.lock().unwrap().len(), MAX_PHONES);

            // A list that cannot be saved takes no phone and keeps its code. The folder is made
            // on the way, so the file is put where no user could make one: inside a file.
            let blocked = std::env::temp_dir().join(format!("tandem-computer-blocked-{}", Uuid::new_v4()));
            std::fs::write(&blocked, "a file where a folder should be").unwrap();
            let doomed = server_with(Some(blocked.join(PAIRING_FILE))).await;
            *doomed.shared.code.lock().unwrap() =
                Some(PairingCode { digits: "654321".to_owned(), expires: Instant::now() + CODE_TTL });
            let unsaved = doomed.client.post(format!("{}/__tandem/pair", doomed.base))
                .json(&serde_json::json!({ "code": "654321", "name": "iPhone" })).send().await.unwrap();
            assert_eq!(unsaved.status(), StatusCode::INTERNAL_SERVER_ERROR);
            assert_eq!(body(unsaved).await.1["message"], COULD_NOT_SAVE);
            assert!(doomed.shared.pairings.lock().unwrap().is_empty());
            assert_eq!(doomed.shared.code.lock().unwrap().as_ref().map(|code| code.digits.as_str()), Some("654321"));
            // ... and a forget that cannot be saved keeps every phone.
            doomed.shared.pairings.lock().unwrap().push(Phone { token: new_token(), name: "Kept".to_owned(), paired_at: 9 });
            assert_eq!(forget_all(&doomed.shared), Err(COULD_NOT_SAVE.to_string()));
            assert_eq!(doomed.shared.pairings.lock().unwrap().len(), 1);
            // Read the token out first: a lock guard kept alive in the argument would deadlock.
            let kept = doomed.shared.pairings.lock().unwrap()[0].token.clone();
            assert_eq!(revoke(&doomed.shared, &kept), Err(COULD_NOT_SAVE.to_string()));
            std::fs::remove_file(&blocked).unwrap();
            // Where saving is possible, it forgets.
            assert_eq!(forget_all(&server.shared), Ok(()));
            assert!(server.shared.pairings.lock().unwrap().is_empty());

            // Starts in flight hold their place until they end, so parallel requests cannot pass
            // the limits together.
            let phone = Phone { token: new_token(), name: "iPhone".to_owned(), paired_at: 2 };
            let other = Phone { token: new_token(), name: "Other".to_owned(), paired_at: 3 };
            let third = Phone { token: new_token(), name: "Third".to_owned(), paired_at: 4 };
            let held = [reserve(&server.shared, &phone).unwrap(), reserve(&server.shared, &phone).unwrap()];
            let others = [reserve(&server.shared, &other).unwrap(), reserve(&server.shared, &other).unwrap()];
            // The refusal is the same one the route answers with.
            let refused = reserve(&server.shared, &phone).err().unwrap();
            assert_eq!(refused.status(), StatusCode::TOO_MANY_REQUESTS);
            let bytes = axum::body::to_bytes(refused.into_body(), 1024).await.unwrap();
            assert_eq!(serde_json::from_slice::<serde_json::Value>(&bytes).unwrap()["message"], TOO_MANY_STREAMS);
            assert!(reserve(&server.shared, &other).is_err(), "a phone may hold two places");
            assert!(reserve(&server.shared, &third).is_err(), "the computer may hold four");
            assert_eq!(server.shared.streams.lock().unwrap().starting.get(&phone.token), Some(&2));
            drop(held);
            assert_eq!(server.shared.streams.lock().unwrap().starting.get(&phone.token), None);
            assert!(reserve(&server.shared, &third).is_ok(), "a freed place is free for any phone");
            let again = [reserve(&server.shared, &phone).ok().unwrap(), reserve(&server.shared, &phone).ok().unwrap()];
            assert!(reserve(&server.shared, &third).is_err(), "the computer is full again");
            drop((again, others));
            assert!(server.shared.streams.lock().unwrap().starting.is_empty());
        });
    }

    #[test]
    fn a_phone_can_end_its_own_pairing() {
        tauri::async_runtime::block_on(async {
            let folder = std::env::temp_dir().join(format!("tandem-computer-test-{}", Uuid::new_v4()));
            let file = folder.join(PAIRING_FILE);
            let server = server_with(Some(file.clone())).await;
            let client = &server.client;
            let base = &server.base;
            let pair = client.post(format!("{base}/__tandem/pair")).json(&serde_json::json!({ "code": "123456", "name": "iPhone" }))
                .send().await.unwrap();
            let (status, paired) = body(pair).await;
            assert_eq!(status, StatusCode::OK);
            let token = paired["token"].as_str().unwrap().to_owned();
            let owned = authorized(&token);

            // It has a stream, which ends with the pairing.
            let stream_id = Uuid::new_v4().simple().to_string();
            server.shared.streams.lock().unwrap().open.insert(stream_id.clone(), Stream {
                phone: token.clone(),
                lease: "1".to_owned(),
                browser: BrowserInfo::default(),
                proxy: lan_media::proxy("http://127.0.0.1:9/torrents/1/stream/0", stream_id.clone()).unwrap(),
                seen: Instant::now(),
            });

            // Ending a pairing that does not exist is refused like any unknown phone.
            assert_eq!(client.delete(format!("{base}/__tandem/pair")).send().await.unwrap().status(), StatusCode::UNAUTHORIZED);
            let ended = client.delete(format!("{base}/__tandem/pair")).headers(owned.clone()).send().await.unwrap();
            assert_eq!(ended.status(), StatusCode::NO_CONTENT);
            assert!(server.shared.pairings.lock().unwrap().is_empty());
            assert!(server.shared.streams.lock().unwrap().open.is_empty());
            // The token is gone from the file as well, and no longer opens anything.
            let saved = Mutex::new(Vec::new());
            read_pairings(&file, &saved);
            assert!(saved.lock().unwrap().is_empty());
            assert_eq!(client.get(format!("{base}/__tandem/status")).headers(owned.clone()).send().await.unwrap().status(),
                StatusCode::UNAUTHORIZED);
            assert_eq!(*server.notified.lock().unwrap(), 2);
        });
    }
}
