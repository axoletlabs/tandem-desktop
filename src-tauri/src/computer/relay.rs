//! The Tandem relay link of "Use my computer": this computer as an engine for a phone away
//! from home.
//!
//! While the server of the parent module runs, one task keeps a socket open to
//! `wss://tandem.axolet.com/engine`. The protocol is the header comment of `backend/server.mjs`
//! in axoletlabs/tandem; this file is its engine half:
//!
//! - **Identity.** The computer generates an id and a secret once and keeps them, with its
//!   relay-paired phones, in `computer-engine.json` next to the pairing file. The first frame,
//!   `engine.hello`, carries both and the phone list (by token hash); the relay stores hashes
//!   only and follows the computer's list, so a relay restart, or a phone forgotten while the
//!   link was down, changes nothing. The pairing code of the Wi-Fi server is the relay's too:
//!   it is sent after every hello and whenever it changes, and either side spending it tells
//!   the other.
//! - **Streams.** `stream.start` runs the two steps of `torrent_start` and picks the file with
//!   `pickFile`, as the Wi-Fi server does, then answers `stream.ready` with the size and type
//!   that the loopback media route reports. `stream.read` fetches one byte range from that
//!   same route (`lan_media`, never a second proxy) and sends it as binary frames of at most
//!   64 KiB, each behind four bytes of read id. `stream.status` and `stream.stop` finish the
//!   contract. Every stream lives in the parent's table under the relay's id, so the idle
//!   sweep, the limits and "forget" cover it, and every one of them ends when the socket goes.
//! - **Rooms.** "Watch together" hosted here, over the relay: `computer_room_share` has the
//!   link send `room.share` for the room's file, and the relay answers `room.shared` with the
//!   address the host gives its guests. The stream is a stream like any other, owned by
//!   `room`, and kept while the room lasts; `computer_room_unshare` ends it.
//! - **Link.** A socket that closes is reopened after a growing delay; a relay that stays
//!   silent for 45 seconds is treated as gone. The app sends `ping` every 15 seconds to tell
//!   the difference. Nothing here is logged: the frames carry magnets and hashes.

use std::{
    collections::{HashMap, HashSet},
    path::{Path as FsPath, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering},
    },
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use axum::http::{StatusCode, header};
use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::sync::{mpsc, oneshot, watch};
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use uuid::Uuid;

use super::MAX_PHONES;
use super::{
    COULD_NOT_SAVE, COULD_NOT_START, MAX_STREAMS, NO_ENGINE, STOP_GRACE, TOO_MANY_STREAMS, TURN_ON_FIRST, UNPAIRED,
    BrowserInfo, Phone, PhoneInfo, Shared, SharedRoom, StreamRequest, device_name, end_stream, open_stream_with, reserve, write_new,
};

/// The relay's engine socket. Tests and the CI smoke run point it at loopback.
const DEFAULT_URL: &str = "wss://tandem.axolet.com/engine";
const ENGINE_FILE: &str = "computer-engine.json";
const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
const RECONNECT_MIN: Duration = Duration::from_secs(1);
const RECONNECT_MAX: Duration = Duration::from_secs(60);
const HELLO_TIMEOUT: Duration = Duration::from_secs(15);
const KEEPALIVE: Duration = Duration::from_secs(15);
const SILENCE_LIMIT: Duration = Duration::from_secs(45);
const READ_TIMEOUT: Duration = Duration::from_secs(60);
/// Metadata can take a minute when the host's own torrent has only just started.
const SHARE_TIMEOUT: Duration = Duration::from_secs(3 * 60);
/// The relay's id, in the stream table, for the stream a room's host shares.
const ROOM_OWNER: &str = "room";
/// File bytes in one binary frame, after the four bytes of read id.
const DATA_FRAME_BYTES: usize = 64 * 1024;
/// The most one `stream.read` may ask for: one chunk of the relay's cache.
const MAX_READ_BYTES: u64 = 2 * 1024 * 1024;
/// Frames waiting to be written. Sixteen of 64 KiB bound how far the reads may run ahead of
/// the relay, and so of the viewer.
const OUTBOUND_QUEUE: usize = 16;
/// The largest control frame the relay may send; its frames are a few hundred bytes.
const MAX_FRAME_CHARS: usize = 16 * 1024;
/// Reads served at once. The relay asks for at most four chunks on each of eight streams.
const MAX_READS: usize = 32;
const READ_BUSY: &str = "The computer is busy. Try again in a moment.";
const STREAM_STOPPED: &str = "The stream was stopped.";
const SHARE_LINK_CLOSED: &str = "The relay link closed before the room was shared.";
const SHARE_TOO_LONG: &str = "The relay took too long to share the room.";
const STREAM_ENDED: &str = "The stream ended. Play the source again.";
const COULD_NOT_READ: &str = "The computer could not read the stream.";
const READ_TOO_LONG: &str = "The computer took too long to read the stream.";
const ENDED_EARLY: &str = "The stream ended early.";

type Frame = Value;

enum Outbound {
    Text(String),
    Data(Vec<u8>),
}

/// One phone paired through the relay, as the relay names it. `token_hash` is the relay's
/// sha256 of the phone's token; the token itself never reaches this computer.
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RelayPhone {
    id: String,
    token_hash: String,
    name: String,
    /// Unix time in milliseconds.
    paired_at: u64,
}

/// What the computer keeps in its data folder: generated once, then only the phones change.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Identity {
    id: String,
    secret: String,
    #[serde(default)]
    phones: Vec<RelayPhone>,
}

/// The link to the relay while "Use my computer" is switched on.
pub(crate) struct Link {
    shared: Arc<Shared>,
    /// `http://127.0.0.1:<port>`: this computer's own server, where ranges are read from.
    loopback: String,
    client: reqwest::Client,
    connector: Option<tokio_tungstenite::Connector>,
    url: String,
    id: String,
    secret: String,
    phones: Arc<Mutex<Vec<RelayPhone>>>,
    folder: Option<PathBuf>,
    /// Set while a socket is open; the reads send through it, in order with their `stream.end`.
    out: Mutex<Option<mpsc::Sender<Outbound>>>,
    /// Set while a socket is open; every other control frame goes through it, never dropped.
    control: Mutex<Option<mpsc::UnboundedSender<String>>>,
    /// Counted up whenever a socket ends, so a start from an earlier socket cannot land.
    generation: Arc<AtomicU64>,
    /// Reads being served right now.
    reading: AtomicUsize,
    /// Shares asked for and not yet answered, by this computer's own id.
    shares: Mutex<HashMap<String, oneshot::Sender<Result<SharedRoom, String>>>>,
    /// Stream ids with a start still in flight.
    starting: Mutex<HashSet<String>>,
    /// Starts to undo as soon as they are done.
    stopping: Mutex<HashSet<String>>,
    connected: AtomicBool,
    stop: watch::Sender<bool>,
    task: Mutex<Option<tauri::async_runtime::JoinHandle<()>>>,
}

enum SessionEnd {
    Stopped,
    Dropped,
}

/// Counts a read until it is done, however it ends.
struct Reading<'a>(&'a AtomicUsize);

impl Drop for Reading<'_> {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

fn now_millis() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |since| since.as_millis() as u64)
}

/// Thirty-two hex characters from the operating system's random source.
fn random_hex() -> String {
    Uuid::new_v4().simple().to_string()
}

fn identity_path(folder: &FsPath) -> PathBuf {
    folder.join(ENGINE_FILE)
}

fn is_hex(value: &str, length: usize) -> bool {
    value.len() == length && value.bytes().all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

fn is_phone_id(value: &str) -> bool {
    (1..=32).contains(&value.len()) && value.bytes().all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit())
}

fn relay_phone_shape(phone: &RelayPhone) -> bool {
    is_phone_id(&phone.id) && is_hex(&phone.token_hash, 64)
}

/// The identity on disk, or a new one written there. A file that is missing or damaged makes a
/// new identity, whose phones then pair again; one that cannot be written is kept for this run.
fn load_identity(folder: &FsPath) -> Identity {
    let path = identity_path(folder);
    if let Ok(text) = std::fs::read_to_string(&path) {
        if let Ok(saved) = serde_json::from_str::<Identity>(&text) {
            let secret_shape = (32..=256).contains(&saved.secret.len())
                && saved.secret.bytes().all(|byte| (0x21..=0x7e).contains(&byte));
            if is_hex(&saved.id, 32) && secret_shape && saved.phones.len() <= MAX_PHONES
                && saved.phones.iter().all(relay_phone_shape)
            {
                return saved;
            }
        }
    }
    let fresh = Identity {
        id: random_hex(),
        secret: format!("{}{}", random_hex(), random_hex()),
        phones: Vec::new(),
    };
    let _ = write_new(&path, &serde_json::to_vec_pretty(&fresh).unwrap_or_default());
    fresh
}

/// A binary frame: the read id, four bytes big-endian, then the file bytes.
fn data_frame(rid: u32, bytes: Vec<u8>) -> Vec<u8> {
    let mut frame = Vec::with_capacity(4 + bytes.len());
    frame.extend_from_slice(&rid.to_be_bytes());
    frame.extend_from_slice(&bytes);
    frame
}

fn text_of(frame: &Frame, name: &str) -> Option<String> {
    match frame.get(name) {
        Some(Value::String(value)) if value.len() <= 4096 => Some(value.clone()),
        _ => None,
    }
}

/// An id: short and plain, so it can never be confused with a frame of its own.
fn id_of(frame: &Frame, name: &str) -> Option<String> {
    text_of(frame, name)
        .filter(|value| (1..=64).contains(&value.len()) && value.bytes().all(|byte| byte.is_ascii_alphanumeric()))
}

fn number_of(frame: &Frame, name: &str) -> Option<u64> {
    frame.get(name).and_then(Value::as_u64)
}

/// The TLS setup for the socket: a provider named here, not picked from crate features, and
/// the webpki roots.
fn tls_connector() -> Option<tokio_tungstenite::Connector> {
    #[allow(deprecated)]
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let mut roots = rustls::RootCertStore::empty();
    roots.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
    let config = rustls::ClientConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .ok()?
        .with_root_certificates(roots)
        .with_no_client_auth();
    Some(tokio_tungstenite::Connector::Rustls(Arc::new(config)))
}

/// The pairing code while it can still be used, with the time it has left.
fn current_code(shared: &Shared) -> Option<(String, Duration)> {
    let code = shared.code.lock().unwrap().as_ref()?.clone();
    let left = code.expires.saturating_duration_since(Instant::now());
    (left > Duration::ZERO).then_some((code.digits, left))
}

/// The ids of the open streams whose owner `owned` accepts.
fn streams_of(shared: &Shared, owned: &dyn Fn(&str) -> bool) -> Vec<String> {
    shared.streams.lock().unwrap().open.iter()
        .filter(|(_, stream)| owned(&stream.phone))
        .map(|(id, _)| id.clone())
        .collect()
}

impl Link {
    /// Opens the link: a task that connects, answers the relay, and reconnects as needed.
    /// `folder` is where the identity is kept; `url` replaces the relay's address, for tests.
    pub(crate) fn start(
        shared: Arc<Shared>,
        port: u16,
        folder: Option<PathBuf>,
        url: Option<String>,
    ) -> Result<Arc<Self>, String> {
        let identity = folder.as_deref().map(load_identity);
        let (id, secret, phones) = match identity {
            Some(identity) => (identity.id, identity.secret, identity.phones),
            None => (random_hex(), format!("{}{}", random_hex(), random_hex()), Vec::new()),
        };
        let client = reqwest::Client::builder()
            .no_proxy()
            .http1_only()
            .connect_timeout(CONNECT_TIMEOUT)
            .read_timeout(READ_TIMEOUT)
            .build()
            .map_err(|_| COULD_NOT_START.to_string())?;
        let url = url.unwrap_or_else(|| std::env::var("TANDEM_ENGINE_URL").unwrap_or_else(|_| DEFAULT_URL.to_string()));
        let (stop, stopped) = watch::channel(false);
        let link = Arc::new(Self {
            shared,
            loopback: format!("http://127.0.0.1:{port}"),
            client,
            connector: tls_connector(),
            url,
            id,
            secret,
            phones: Arc::new(Mutex::new(phones)),
            folder,
            out: Mutex::new(None),
            control: Mutex::new(None),
            generation: Arc::new(AtomicU64::new(0)),
            reading: AtomicUsize::new(0),
            shares: Mutex::new(HashMap::new()),
            starting: Mutex::new(HashSet::new()),
            stopping: Mutex::new(HashSet::new()),
            connected: AtomicBool::new(false),
            stop,
            task: Mutex::new(None),
        });
        let task = tauri::async_runtime::spawn(supervise(link.clone(), stopped));
        *link.task.lock().unwrap() = Some(task);
        Ok(link)
    }

    /// True while the relay has answered the hello.
    pub(crate) fn connected(&self) -> bool {
        self.connected.load(Ordering::SeqCst)
    }

    /// The phones paired through the relay, for the "Paired phones" list.
    pub(crate) fn phones(&self) -> Vec<PhoneInfo> {
        self.phones.lock().unwrap().iter()
            .map(|phone| PhoneInfo { name: phone.name.clone(), paired_at: phone.paired_at })
            .collect()
    }

    /// "Forget all phones" on the computer: the relay forgets them too.
    pub(crate) async fn forget_phones(self: &Arc<Self>) -> Result<(), String> {
        // The list is let go before the stream table is read: no two locks are ever held
        // together here, and a start holds the table while it reads this list.
        let forgotten = {
            let mut phones = self.phones.lock().unwrap();
            let previous = std::mem::take(&mut *phones);
            if let Err(message) = self.persist(&phones) {
                *phones = previous;
                return Err(message);
            }
            previous
        };
        // Its streams end with the pairing.
        for id in streams_of(&self.shared, &|owner| forgotten.iter().any(|phone| phone.id == owner)) {
            end_stream(&self.shared, &id, None).await;
        }
        self.post(json!({ "t": "phones.forget" }).to_string());
        (self.shared.notify)();
        Ok(())
    }

    /// Has the relay show the pairing code for `ttl` more time.
    pub(crate) fn set_code(&self, digits: &str, ttl: Duration) {
        self.post(json!({ "t": "engine.code", "code": digits, "ttl": ttl.as_secs().max(1) }).to_string());
    }

    /// The code was spent on the Wi-Fi: the relay must not accept it too.
    pub(crate) fn clear_code(&self) {
        self.post(json!({ "t": "engine.code", "code": null }).to_string());
    }

    /// `room.share`: this computer's file for the guests of a room it hosts. The relay names
    /// the stream and answers with its address there, or with why it would not.
    pub(crate) async fn share(
        &self,
        room: &str,
        magnet: String,
        file_idx: Option<usize>,
        filename: Option<String>,
    ) -> Result<SharedRoom, String> {
        if !self.connected() {
            return Err(TURN_ON_FIRST.to_string());
        }
        let rid = random_hex();
        let (done, answered) = oneshot::channel();
        self.shares.lock().unwrap().insert(rid.clone(), done);
        self.post(json!({
            "t": "room.share", "rid": rid, "room": room, "magnet": magnet, "fileIdx": file_idx, "filename": filename,
        }).to_string());
        let outcome = tokio::time::timeout(SHARE_TIMEOUT, answered).await;
        self.shares.lock().unwrap().remove(&rid);
        match outcome {
            Ok(Ok(answer)) => answer,
            Ok(Err(_)) => Err(SHARE_LINK_CLOSED.to_string()),
            Err(_) => Err(SHARE_TOO_LONG.to_string()),
        }
    }

    /// `room.unshare`: the room's stream ends when its host leaves the player.
    pub(crate) fn unshare(&self, id: &str) {
        self.post(json!({ "t": "room.unshare", "id": id }).to_string());
    }

    /// Ends the link and its streams. Safe to call twice.
    pub(crate) async fn stop(&self) {
        let _ = self.stop.send(true);
        let task = self.task.lock().unwrap().take();
        if let Some(mut task) = task {
            if tokio::time::timeout(STOP_GRACE, &mut task).await.is_err() {
                task.abort();
                let _ = task.await;
            }
        }
        // A task that had to be cut short could not tidy up; this can, twice over.
        self.disconnect().await;
    }

    /// Writes the identity with `phones`; a failure leaves the file as it was.
    fn persist(&self, phones: &[RelayPhone]) -> Result<(), String> {
        let Some(folder) = &self.folder else {
            return Ok(());
        };
        let identity = Identity {
            id: self.id.clone(),
            secret: self.secret.clone(),
            phones: phones.to_vec(),
        };
        let body = serde_json::to_vec_pretty(&identity).map_err(|_| COULD_NOT_SAVE.to_string())?;
        write_new(&identity_path(folder), &body)
    }

    async fn send(&self, out: Outbound) -> Result<(), ()> {
        let sender = self.out.lock().unwrap().clone();
        match sender {
            Some(sender) => sender.send(out).await.map_err(|_| ()),
            None => Err(()),
        }
    }

    /// A control frame. Its own channel has no queue limit: these are few and small, and an
    /// answer the relay waits for must not be dropped behind a queue of video.
    fn post(&self, text: String) {
        if let Some(sender) = self.control.lock().unwrap().clone() {
            let _ = sender.send(text);
        }
    }

    fn hello_phones(&self) -> Vec<Value> {
        self.phones.lock().unwrap().iter()
            .map(|phone| json!({ "id": phone.id, "tokenHash": phone.token_hash, "name": phone.name, "pairedAt": phone.paired_at }))
            .collect()
    }

    /// Everything a closed socket leaves behind: the relay's streams and the places they held.
    async fn disconnect(&self) {
        *self.out.lock().unwrap() = None;
        *self.control.lock().unwrap() = None;
        self.generation.fetch_add(1, Ordering::SeqCst);
        self.starting.lock().unwrap().clear();
        self.stopping.lock().unwrap().clear();
        self.shares.lock().unwrap().clear();
        if self.connected.swap(false, Ordering::SeqCst) {
            (self.shared.notify)();
        }
        let phones: Vec<String> = self.phones.lock().unwrap().iter().map(|phone| phone.id.clone()).collect();
        for id in streams_of(&self.shared, &|owner| owner == ROOM_OWNER || phones.iter().any(|phone| phone == owner)) {
            end_stream(&self.shared, &id, None).await;
        }
    }

    /// One text frame from the relay. `Err` means the link is not to be trusted and is reopened.
    fn handle(self: &Arc<Self>, text: &str) -> Result<(), ()> {
        if text.len() > MAX_FRAME_CHARS {
            return Err(());
        }
        let frame: Frame = serde_json::from_str(text).map_err(|_| ())?;
        match frame.get("t").and_then(Value::as_str) {
            Some("pong") => Ok(()),
            Some("phone.paired") => self.phone_paired(frame.get("phone")),
            Some("phone.forgotten") => self.phone_forgotten(&frame),
            Some("stream.start") => self.start_stream(&frame),
            Some("stream.read") => self.read(&frame),
            Some("stream.status") => self.stream_status(&frame),
            Some("stream.stop") => self.stop_stream(&frame),
            Some("room.shared") => self.room_shared(&frame),
            _ => Ok(()),
        }
    }

    /// A phone paired with the code through the relay: kept like a Wi-Fi phone, and the code
    /// is spent here too.
    fn phone_paired(self: &Arc<Self>, phone: Option<&Value>) -> Result<(), ()> {
        let Some(object) = phone.and_then(Value::as_object) else {
            return Err(());
        };
        let paired_at = object.get("pairedAt").and_then(Value::as_u64).unwrap_or_else(now_millis);
        let id = object.get("id").and_then(Value::as_str).filter(|id| is_phone_id(id)).ok_or(())?.to_owned();
        let token_hash = object.get("tokenHash").and_then(Value::as_str).filter(|hash| is_hex(hash, 64)).ok_or(())?.to_owned();
        let added = RelayPhone {
            id,
            token_hash,
            name: device_name(object.get("name").and_then(Value::as_str)),
            paired_at,
        };
        {
            let mut phones = self.phones.lock().unwrap();
            if phones.iter().any(|phone| phone.id == added.id && phone.token_hash == added.token_hash) {
                return Ok(());
            }
            if phones.len() >= MAX_PHONES {
                return Err(());
            }
            phones.push(added);
            // A pairing the disk cannot save is not made: the relay forgets it at the next
            // hello, since this computer's list does not have it.
            if self.persist(&phones).is_err() {
                let _ = phones.pop();
                return Err(());
            }
        }
        // Single use, on both ways in.
        self.shared.code.lock().unwrap().take();
        (self.shared.notify)();
        Ok(())
    }

    /// A phone ended its own pairing: gone from the list and the file, and its streams end.
    fn phone_forgotten(self: &Arc<Self>, frame: &Frame) -> Result<(), ()> {
        let Some(id) = id_of(frame, "id") else {
            return Ok(());
        };
        let removed = {
            let mut phones = self.phones.lock().unwrap();
            let previous = phones.clone();
            phones.retain(|phone| phone.id != id);
            let removed = phones.len() != previous.len();
            if removed && self.persist(&phones).is_err() {
                *phones = previous;
                false
            } else {
                removed
            }
        };
        if !removed {
            return Ok(());
        }
        let shared = self.shared.clone();
        let notify = shared.notify.clone();
        tauri::async_runtime::spawn(async move {
            for stream in streams_of(&shared, &|owner| owner == id) {
                end_stream(&shared, &stream, None).await;
            }
            notify();
        });
        Ok(())
    }

    /// `stream.start`: the two steps of `torrent_start`, then the file's size and type.
    fn start_stream(self: &Arc<Self>, frame: &Frame) -> Result<(), ()> {
        let (Some(id), Some(phone)) = (id_of(frame, "id"), id_of(frame, "phone")) else {
            return Ok(());
        };
        let magnet = text_of(frame, "magnet").unwrap_or_default();
        let file_idx = number_of(frame, "fileIdx").and_then(|value| usize::try_from(value).ok());
        let filename = text_of(frame, "filename");
        // The room's stream is asked for by this computer itself, for its guests.
        if phone != ROOM_OWNER && !self.phones.lock().unwrap().iter().any(|known| known.id == phone) {
            self.post(json!({ "t": "stream.failed", "id": id, "message": UNPAIRED }).to_string());
            return Ok(());
        }
        let started = {
            let mut starting = self.starting.lock().unwrap();
            if starting.contains(&id) || starting.len() >= MAX_STREAMS {
                false
            } else {
                starting.insert(id.clone());
                true
            }
        };
        if !started {
            self.post(json!({ "t": "stream.failed", "id": id, "message": TOO_MANY_STREAMS }).to_string());
            return Ok(());
        }
        let began = self.generation.load(Ordering::SeqCst);
        let link = self.clone();
        tauri::async_runtime::spawn(async move {
            link.open(&id, &phone, magnet, file_idx, filename, began).await;
            link.starting.lock().unwrap().remove(&id);
            link.stopping.lock().unwrap().remove(&id);
        });
        Ok(())
    }

    async fn open(
        &self,
        id: &str,
        phone: &str,
        magnet: String,
        file_idx: Option<usize>,
        filename: Option<String>,
        began: u64,
    ) {
        let failed = |message: &str| {
            self.post(json!({ "t": "stream.failed", "id": id, "message": message }).to_string());
        };
        let Some(torrents) = self.shared.torrents.clone() else {
            failed(NO_ENGINE);
            return;
        };
        // A stop that came first is honoured without starting anything.
        if self.stopping.lock().unwrap().remove(id) {
            return;
        }
        // Starts in flight hold their place, as on the Wi-Fi.
        let owner = Phone { token: phone.to_owned(), name: String::new(), paired_at: 0 };
        let Ok(place) = reserve(&self.shared, &owner) else {
            failed(TOO_MANY_STREAMS);
            return;
        };
        let _place = place;
        // A start that began on an earlier socket must not land once that socket is gone.
        let paired = self.phones.clone();
        let generation = self.generation.clone();
        let opened = open_stream_with(
            &self.shared,
            &torrents,
            phone,
            StreamRequest { magnet, file_idx, filename },
            Some(id),
            &move |owner: &str| {
                generation.load(Ordering::SeqCst) == began
                    && (owner == ROOM_OWNER || paired.lock().unwrap().iter().any(|known| known.id == owner))
            },
        )
        .await;
        let (_, file, browser) = match opened {
            Ok(opened) => opened,
            Err(message) => {
                failed(&message);
                return;
            }
        };
        // Stopped while the engine worked: undone now that there is something to undo.
        if self.stopping.lock().unwrap().remove(id) {
            end_stream(&self.shared, id, None).await;
            return;
        }
        // The size and type come from the same route the phone will read, asked the way a
        // video element asks before it plays.
        let url = format!("{}/__tandem/streams/{id}/media", self.loopback);
        let described = match self.client.head(&url).send().await {
            Ok(response) if response.status() == StatusCode::OK => {
                let size = response.headers().get(header::CONTENT_LENGTH)
                    .and_then(|value| value.to_str().ok())
                    .and_then(|value| value.parse::<u64>().ok());
                let mime = response.headers().get(header::CONTENT_TYPE)
                    .and_then(|value| value.to_str().ok())
                    .map(|value| value.split(';').next().unwrap_or(value).trim().to_owned());
                size.zip(mime)
            }
            _ => None,
        };
        let Some((size, mime)) = described else {
            end_stream(&self.shared, id, None).await;
            failed("The computer could not open that file.");
            return;
        };
        // Stopped while the file was described, or the socket changed: not ready after all.
        let current = {
            let streams = self.shared.streams.lock().unwrap();
            let stopped = self.stopping.lock().unwrap().remove(id);
            streams.open.contains_key(id) && !stopped
        };
        if !current || self.generation.load(Ordering::SeqCst) != began {
            end_stream(&self.shared, id, None).await;
            failed(STREAM_STOPPED);
            return;
        }
        self.post(browser.fields(json!({
            "t": "stream.ready", "id": id, "size": size, "mime": mime, "fileIdx": file,
        })).to_string());
    }

    /// `stream.read { id, offset, length, rid }`: one range of the file, in data frames.
    fn read(self: &Arc<Self>, frame: &Frame) -> Result<(), ()> {
        let (Some(id), Some(offset), Some(length), Some(rid)) = (
            id_of(frame, "id"),
            number_of(frame, "offset"),
            number_of(frame, "length"),
            number_of(frame, "rid"),
        ) else {
            return Ok(());
        };
        let (true, Some(rid)) = (
            length > 0 && length <= MAX_READ_BYTES && offset.checked_add(length).is_some(),
            u32::try_from(rid).ok(),
        ) else {
            return Ok(());
        };
        // A reading relay counts as being watched, like a reading video element.
        // No frame of this read will ever follow, so these answers need no turn behind the video.
        if !self.touch(&id) {
            self.post(json!({ "t": "stream.end", "rid": rid, "error": STREAM_ENDED }).to_string());
            return Ok(());
        }
        if self.reading.fetch_add(1, Ordering::SeqCst) >= MAX_READS {
            self.reading.fetch_sub(1, Ordering::SeqCst);
            self.post(json!({ "t": "stream.end", "rid": rid, "error": READ_BUSY }).to_string());
            return Ok(());
        }
        let link = self.clone();
        tauri::async_runtime::spawn(async move { link.serve_read(&id, offset, length, rid).await });
        Ok(())
    }

    async fn serve_read(&self, id: &str, offset: u64, length: u64, rid: u32) {
        let _reading = Reading(&self.reading);
        let ended = |error: Option<&str>| {
            Outbound::Text(match error {
                Some(error) => json!({ "t": "stream.end", "rid": rid, "error": error }),
                None => json!({ "t": "stream.end", "rid": rid }),
            }.to_string())
        };
        let url = format!("{}/__tandem/streams/{id}/media", self.loopback);
        let range = format!("bytes={offset}-{}", offset + length - 1);
        let request = self.client.get(&url).header(header::RANGE, range).send();
        let mut response = match tokio::time::timeout(CONNECT_TIMEOUT + READ_TIMEOUT, request).await {
            Ok(Ok(response)) if response.status() == StatusCode::PARTIAL_CONTENT => response,
            Ok(Ok(response)) if response.status() == StatusCode::NOT_FOUND => {
                let _ = self.send(ended(Some(STREAM_ENDED))).await;
                return;
            }
            _ => {
                let _ = self.send(ended(Some(COULD_NOT_READ))).await;
                return;
            }
        };
        let mut pending: Vec<u8> = Vec::with_capacity(DATA_FRAME_BYTES);
        let mut sent: u64 = 0;
        let outcome = loop {
            match tokio::time::timeout(READ_TIMEOUT, response.chunk()).await {
                Err(_) => break Some(READ_TOO_LONG),
                Ok(Err(_)) => break Some(COULD_NOT_READ),
                Ok(Ok(None)) => break None,
                Ok(Ok(Some(bytes))) => {
                    let take = (length - sent).min(bytes.len() as u64) as usize;
                    pending.extend_from_slice(&bytes[..take]);
                    sent += take as u64;
                    // Whole frames go out as they fill; the socket's turn to write them is the
                    // queue's, so a slow relay slows the reads and nothing piles up.
                    while pending.len() >= DATA_FRAME_BYTES {
                        let rest = pending.split_off(DATA_FRAME_BYTES);
                        let frame = std::mem::replace(&mut pending, rest);
                        if self.send(Outbound::Data(data_frame(rid, frame))).await.is_err() {
                            return;
                        }
                    }
                    if sent >= length {
                        break None;
                    }
                }
            }
        };
        if !pending.is_empty() && self.send(Outbound::Data(data_frame(rid, pending))).await.is_err() {
            return;
        }
        let error = match outcome {
            Some(error) => Some(error),
            None if sent == length => None,
            None => Some(ENDED_EARLY),
        };
        let _ = self.send(ended(error)).await;
    }

    /// `stream.status { id, rid }`: the torrent's progress, the way the player reads it.
    fn stream_status(self: &Arc<Self>, frame: &Frame) -> Result<(), ()> {
        let (Some(id), Some(rid)) = (id_of(frame, "id"), number_of(frame, "rid")) else {
            return Ok(());
        };
        let lease = match self.touch(&id) {
            false => None,
            true => self.shared.streams.lock().unwrap().open.get(&id).map(|stream| (stream.lease.clone(), stream.browser)),
        };
        let link = self.clone();
        tauri::async_runtime::spawn(async move {
            let answer = match (lease, link.shared.torrents.as_ref()) {
                (None, _) => json!({ "t": "stream.state", "id": id, "rid": rid, "error": STREAM_ENDED }),
                (_, None) => json!({ "t": "stream.state", "id": id, "rid": rid, "error": NO_ENGINE }),
                (Some((lease, browser)), Some(torrents)) => match torrents.status(&lease).await {
                    Ok(status) => json!({ "t": "stream.state", "id": id, "rid": rid, "status": browser.fields(json!(status)) }),
                    Err(message) => {
                        // The engine lost the lease; the phone is told to play the source again.
                        end_stream(&link.shared, &id, None).await;
                        json!({ "t": "stream.state", "id": id, "rid": rid, "error": message })
                    }
                },
            };
            let _ = link.send(Outbound::Text(answer.to_string())).await;
        });
        Ok(())
    }

    /// `stream.stop { id }`: the stream ends now, or as soon as its start is done.
    fn stop_stream(self: &Arc<Self>, frame: &Frame) -> Result<(), ()> {
        let Some(id) = id_of(frame, "id") else {
            return Ok(());
        };
        if self.starting.lock().unwrap().contains(&id) {
            self.stopping.lock().unwrap().insert(id.clone());
        }
        let link = self.clone();
        tauri::async_runtime::spawn(async move { end_stream(&link.shared, &id, None).await });
        Ok(())
    }

    /// The relay's answer to `room.share`, for whoever is waiting for it.
    fn room_shared(self: &Arc<Self>, frame: &Frame) -> Result<(), ()> {
        let Some(rid) = id_of(frame, "rid") else {
            return Ok(());
        };
        let answer = match text_of(frame, "error") {
            Some(error) => Err(error),
            None => match (id_of(frame, "id"), text_of(frame, "url"), number_of(frame, "size"), text_of(frame, "mime")) {
                (Some(id), Some(url), Some(size), Some(mime)) => Ok(SharedRoom {
                    id, url, size, mime,
                    browser: BrowserInfo {
                        mime: None,
                        index_at_end: frame.get("indexAtEnd").and_then(Value::as_bool),
                        browser_playable: frame.get("browserPlayable").and_then(Value::as_bool),
                    },
                }),
                _ => return Err(()),
            },
        };
        // If the host timed out or left while the file opened, release the late share.
        let waiting = self.shares.lock().unwrap().remove(&rid);
        let undelivered = match waiting {
            Some(done) => done.send(answer).err(),
            None => Some(answer),
        };
        if let Some(Ok(shared)) = undelivered {
            self.unshare(&shared.id);
        }
        Ok(())
    }

    /// The engine's own sweep stops a stream nobody reads for three minutes. A room's guests
    /// ask nothing while the film is paused, and the relay keeps its side: kept here as well.
    fn keep_room_streams(&self) {
        let now = Instant::now();
        for stream in self.shared.streams.lock().unwrap().open.values_mut() {
            if stream.phone == ROOM_OWNER {
                stream.seen = now;
            }
        }
    }

    /// Counts this request as the stream being watched; false when there is no such stream.
    fn touch(&self, id: &str) -> bool {
        match self.shared.streams.lock().unwrap().open.get_mut(id) {
            Some(stream) => {
                stream.seen = Instant::now();
                true
            }
            None => false,
        }
    }
}

/// The task behind the link: a session, then another after a growing delay, until stopped.
async fn supervise(link: Arc<Link>, mut stopped: watch::Receiver<bool>) {
    let mut backoff = RECONNECT_MIN;
    while !*stopped.borrow() {
        let began = Instant::now();
        if let SessionEnd::Stopped = session(&link, &mut stopped).await {
            break;
        }
        link.disconnect().await;
        // A link that held for a while was sound: the next attempt is not held back for its end.
        if began.elapsed() >= RECONNECT_MAX {
            backoff = RECONNECT_MIN;
        }
        // A little irregular, so computers that dropped together do not return together.
        let jitter = Duration::from_millis((Uuid::new_v4().as_u128() % 500) as u64);
        tokio::select! {
            _ = stopped.changed() => break,
            _ = tokio::time::sleep(backoff + jitter) => {}
        }
        backoff = (backoff * 2).min(RECONNECT_MAX);
    }
    link.disconnect().await;
}

/// One socket, from the hello to the end. `Stopped` only when the switch went off.
async fn session(link: &Arc<Link>, stopped: &mut watch::Receiver<bool>) -> SessionEnd {
    let Ok(request) = link.url.as_str().into_client_request() else {
        tokio::time::sleep(RECONNECT_MAX).await;
        return SessionEnd::Dropped;
    };
    let opening = tokio_tungstenite::connect_async_tls_with_config(
        request,
        Some(
            tokio_tungstenite::tungstenite::protocol::WebSocketConfig::default()
                .max_message_size(Some(MAX_FRAME_CHARS))
                .max_frame_size(Some(MAX_FRAME_CHARS)),
        ),
        true,
        link.connector.clone(),
    );
    let (mut socket, _response) = tokio::select! {
        _ = stopped.changed() => return SessionEnd::Stopped,
        opened = tokio::time::timeout(CONNECT_TIMEOUT, opening) => match opened {
            Ok(Ok(connected)) => connected,
            _ => return SessionEnd::Dropped,
        },
    };
    let hello = json!({
        "t": "engine.hello",
        "id": link.id,
        "secret": link.secret,
        "name": link.shared.computer,
        "phones": link.hello_phones(),
    });
    if socket.send(Message::text(hello.to_string())).await.is_err() {
        return SessionEnd::Dropped;
    }
    let answered = tokio::select! {
        _ = stopped.changed() => return SessionEnd::Stopped,
        frame = tokio::time::timeout(HELLO_TIMEOUT, socket.next()) => match frame {
            Ok(Some(Ok(Message::Text(text)))) => serde_json::from_str::<Frame>(text.as_str())
                .ok()
                .filter(|frame| frame.get("t").and_then(Value::as_str) == Some("engine.ready"))
                .is_some(),
            _ => false,
        },
    };
    if !answered {
        return SessionEnd::Dropped;
    }
    let (sender, mut commands) = mpsc::channel::<Outbound>(OUTBOUND_QUEUE);
    let (control, mut controls) = mpsc::unbounded_channel::<String>();
    *link.out.lock().unwrap() = Some(sender.clone());
    *link.control.lock().unwrap() = Some(control.clone());
    if !link.connected.swap(true, Ordering::SeqCst) {
        (link.shared.notify)();
    }
    // The relay forgets a code with the socket before this one.
    if let Some((digits, ttl)) = current_code(&link.shared) {
        link.set_code(&digits, ttl);
    }
    let mut ticks = tokio::time::interval(KEEPALIVE);
    let mut last_frame = Instant::now();
    let end = loop {
        // In a fixed order: what the relay says, then its answers, then video. A queue of
        // frames must never hold back a control frame.
        tokio::select! {
            biased;
            _ = stopped.changed() => break SessionEnd::Stopped,
            text = controls.recv() => {
                let Some(text) = text else { break SessionEnd::Dropped };
                if socket.send(Message::text(text)).await.is_err() {
                    break SessionEnd::Dropped;
                }
            }
            frame = socket.next() => {
                last_frame = Instant::now();
                match frame {
                    Some(Ok(Message::Text(text))) => {
                        if link.handle(text.as_str()).is_err() {
                            break SessionEnd::Dropped;
                        }
                    }
                    // The library answers a ping itself; a pong needs nothing.
                    Some(Ok(Message::Binary(_) | Message::Ping(_) | Message::Pong(_))) => {}
                    Some(Ok(_)) | Some(Err(_)) | None => break SessionEnd::Dropped,
                }
            }
            _ = ticks.tick() => {
                if last_frame.elapsed() > SILENCE_LIMIT {
                    break SessionEnd::Dropped;
                }
                link.keep_room_streams();
                if socket.send(Message::text(json!({ "t": "ping" }).to_string())).await.is_err() {
                    break SessionEnd::Dropped;
                }
            }
            out = commands.recv() => {
                let Some(out) = out else { break SessionEnd::Dropped };
                let message = match out {
                    Outbound::Text(text) => Message::text(text),
                    Outbound::Data(bytes) => Message::binary(bytes),
                };
                if socket.send(message).await.is_err() {
                    break SessionEnd::Dropped;
                }
            }
        }
    };
    *link.out.lock().unwrap() = None;
    *link.control.lock().unwrap() = None;
    drop((sender, control));
    end
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::computer::Stream;
    use crate::lan_media;
    use tokio::net::TcpListener;
    use tokio::sync::mpsc::UnboundedReceiver;

    enum Seen {
        Text(String),
        Binary(Vec<u8>),
    }

    #[derive(Debug)]
    enum Say {
        Frame(Value),
        Close,
    }

    /// A stand-in for the relay on loopback: every frame the link sends is handed to the test,
    /// and the test says what goes back. A socket that ends is followed by the next one.
    async fn fake_relay() -> (String, UnboundedReceiver<Seen>, mpsc::UnboundedSender<Say>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("ws://{}", listener.local_addr().unwrap());
        let (seen, received) = mpsc::unbounded_channel::<Seen>();
        let (say, mut commands) = mpsc::unbounded_channel::<Say>();
        tauri::async_runtime::spawn(async move {
            while let Ok((stream, _)) = listener.accept().await {
                let Ok(mut socket) = tokio_tungstenite::accept_async(stream).await else { continue };
                loop {
                    tokio::select! {
                        frame = socket.next() => match frame {
                            Some(Ok(Message::Text(text))) => { let _ = seen.send(Seen::Text(text.as_str().to_owned())); }
                            Some(Ok(Message::Binary(bytes))) => { let _ = seen.send(Seen::Binary(bytes.to_vec())); }
                            _ => break,
                        },
                        command = commands.recv() => {
                            let Some(command) = command else { return };
                            match command {
                                Say::Frame(value) => {
                                    if socket.send(Message::text(value.to_string())).await.is_err() { break; }
                                }
                                Say::Close => {
                                    let _ = socket.close(None).await;
                                    break;
                                }
                            }
                        }
                    }
                }
            }
        });
        (url, received, say)
    }

    /// Answers like a torrent file of 26 bytes: any single range, and HEAD without a body.
    async fn range_file() -> String {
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
                    let head = text.starts_with("head");
                    let body = b"abcdefghijklmnopqrstuvwxyz";
                    let range = text.lines().find_map(|line| line.trim().strip_prefix("range: bytes="))
                        .and_then(|spec| spec.trim().split_once('-'))
                        .and_then(|(start, end)| Some((start.trim().parse::<usize>().ok()?, end.trim().parse::<usize>().ok()?)));
                    let (status, headers, slice) = match range {
                        Some((start, end)) if start <= end && start < body.len() => {
                            let end = end.min(body.len() - 1);
                            ("206 Partial Content", format!("Content-Range: bytes {start}-{end}/{}\r\n", body.len()), &body[start..=end])
                        }
                        Some(_) => ("416 Range Not Satisfiable", format!("Content-Range: bytes */{}\r\n", body.len()), &body[..0]),
                        None => ("200 OK", String::new(), &body[..]),
                    };
                    let answer = format!(
                        "HTTP/1.1 {status}\r\nContent-Type: video/mp4\r\nContent-Length: {}\r\nAccept-Ranges: bytes\r\n{headers}Connection: close\r\n\r\n",
                        slice.len(),
                    );
                    let answer = if head { answer } else { format!("{answer}{}", String::from_utf8_lossy(slice)) };
                    let _ = socket.write_all(answer.as_bytes()).await;
                    let _ = socket.shutdown().await;
                });
            }
        });
        url
    }

    async fn until(mut condition: impl FnMut() -> bool) -> bool {
        for _ in 0..250 {
            if condition() {
                return true;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        false
    }

    async fn next(seen: &mut UnboundedReceiver<Seen>) -> Seen {
        tokio::time::timeout(Duration::from_secs(5), seen.recv()).await.ok().flatten().expect("the link sent nothing")
    }

    /// The next text frame of that kind, past the link's own pings.
    async fn frame_from(seen: &mut UnboundedReceiver<Seen>, kind: &str) -> Value {
        loop {
            let Seen::Text(text) = next(seen).await else { continue };
            let value: Value = serde_json::from_str(&text).expect("text frames are JSON");
            if value.get("t").and_then(Value::as_str) == Some(kind) {
                return value;
            }
        }
    }

    /// Puts a stream of the relay phone `phone` behind the parent's real router and proxy.
    fn insert_stream(shared: &Shared, upstream: &str, id: &str, phone: &str) {
        shared.streams.lock().unwrap().open.insert(id.to_owned(), Stream {
            phone: phone.to_owned(),
            lease: "1".to_owned(),
            browser: BrowserInfo::default(),
            proxy: lan_media::proxy(upstream, id.to_owned()).unwrap(),
            seen: Instant::now().checked_sub(Duration::from_secs(10)).unwrap_or_else(Instant::now),
        });
    }

    #[test]
    fn a_data_frame_starts_with_its_read_id() {
        assert_eq!(data_frame(0x0102_0304, vec![0xff]), vec![1, 2, 3, 4, 0xff]);
        assert_eq!(data_frame(7, Vec::new()), vec![0, 0, 0, 7]);
        assert!(is_hex("0123456789abcdef0123456789abcdef", 32) && !is_hex("0123456789ABCDEF0123456789ABCDEF", 32));
        assert!(is_phone_id("p12") && !is_phone_id("p-12") && !is_phone_id("P12"));
    }

    #[test]
    fn the_identity_is_made_once_and_a_damaged_file_makes_another() {
        let folder = std::env::temp_dir().join(format!("tandem-relay-identity-{}", Uuid::new_v4()));
        let path = folder.join(ENGINE_FILE);
        assert!(!folder.exists());
        let first = load_identity(&folder);
        assert!(is_hex(&first.id, 32) && is_hex(&first.secret, 64));
        let second = load_identity(&folder);
        assert_eq!((first.id.as_str(), first.secret.as_str()), (second.id.as_str(), second.secret.as_str()));
        // A phone list round-trips through the file.
        let saved = Identity {
            id: first.id.clone(),
            secret: first.secret.clone(),
            phones: vec![RelayPhone { id: "p1".to_owned(), token_hash: "a".repeat(64), name: "iPhone".to_owned(), paired_at: 7 }],
        };
        std::fs::write(&path, serde_json::to_vec_pretty(&saved).unwrap()).unwrap();
        let third = load_identity(&folder);
        assert_eq!(third.id, first.id);
        assert_eq!((third.phones.len(), third.phones[0].name.as_str()), (1, "iPhone"));
        // A damaged file is a new identity, with no phones.
        std::fs::write(&path, "{not json").unwrap();
        let fourth = load_identity(&folder);
        assert_ne!(fourth.id, first.id);
        assert!(fourth.phones.is_empty());
        // So is a phone that could not have come from the relay.
        let saved = Identity {
            id: fourth.id.clone(),
            secret: fourth.secret.clone(),
            phones: vec![RelayPhone { id: "p1".to_owned(), token_hash: "short".to_owned(), name: "Bad".to_owned(), paired_at: 1 }],
        };
        std::fs::write(&path, serde_json::to_vec_pretty(&saved).unwrap()).unwrap();
        assert_ne!(load_identity(&folder).id, fourth.id);
        std::fs::remove_dir_all(&folder).unwrap();
    }

    #[test]
    fn the_link_identifies_itself_shares_the_code_and_reads_ranges_through_the_wi_fi_server() {
        tauri::async_runtime::block_on(async {
            let server = super::super::tests::server().await;
            let shared = server.shared.clone();
            let port: u16 = server.base.rsplit(':').next().unwrap().parse().unwrap();
            let folder = std::env::temp_dir().join(format!("tandem-relay-link-{}", Uuid::new_v4()));
            let (url, mut seen, say) = fake_relay().await;
            let link = Link::start(shared.clone(), port, Some(folder.clone()), Some(url)).unwrap();

            // The hello carries the identity, the computer's name and the (empty) phone list.
            let hello = frame_from(&mut seen, "engine.hello").await;
            assert_eq!(hello["name"], "DESKTOP-7");
            let id = hello["id"].as_str().unwrap().to_owned();
            let secret = hello["secret"].as_str().unwrap().to_owned();
            assert!(is_hex(&id, 32) && is_hex(&secret, 64));
            assert_eq!(hello["phones"], json!([]));
            assert!(!link.connected());
            say.send(Say::Frame(json!({ "t": "engine.ready" }))).unwrap();
            assert!(until(|| link.connected()).await);

            // The code the Wi-Fi server shows went along with the hello.
            let code = frame_from(&mut seen, "engine.code").await;
            assert_eq!(code["code"], "123456");
            let ttl = code["ttl"].as_u64().unwrap();
            assert!((590..=600).contains(&ttl), "ttl {ttl}");

            // A phone paired through the relay is kept like a Wi-Fi phone, saved to the file,
            // and spends the code.
            let hash = "a".repeat(64);
            say.send(Say::Frame(json!({ "t": "phone.paired", "phone": { "id": "p1", "tokenHash": hash, "name": "iPhone", "pairedAt": 7 } }))).unwrap();
            assert!(until(|| link.phones().len() == 1).await);
            assert_eq!((link.phones()[0].name.as_str(), link.phones()[0].paired_at), ("iPhone", 7));
            assert!(shared.code.lock().unwrap().is_none());
            let saved = std::fs::read_to_string(folder.join(ENGINE_FILE)).unwrap();
            assert!(saved.contains(&hash) && saved.contains("\"iPhone\""));

            // A stream of that phone, behind the parent's real router and proxy.
            let upstream = range_file().await;
            let stream_id = "0123456789abcdef0123456789abcdef";
            insert_stream(&shared, &upstream, stream_id, "p1");
            say.send(Say::Frame(json!({ "t": "stream.read", "id": stream_id, "offset": 5, "length": 10, "rid": 7 }))).unwrap();
            let frame = loop {
                match next(&mut seen).await {
                    Seen::Binary(frame) => break frame,
                    Seen::Text(_) => {}
                }
            };
            let mut expected = 7u32.to_be_bytes().to_vec();
            expected.extend_from_slice(b"fghijklmno");
            assert_eq!(frame, expected);
            let end = frame_from(&mut seen, "stream.end").await;
            assert_eq!((end["rid"].as_u64(), end["error"].as_str()), (Some(7), None));
            // Reading it counted as being watched.
            assert!(shared.streams.lock().unwrap().open[stream_id].seen.elapsed() < Duration::from_secs(5));

            // Past the end of the file, and a stream that is not there.
            say.send(Say::Frame(json!({ "t": "stream.read", "id": stream_id, "offset": 30, "length": 5, "rid": 8 }))).unwrap();
            let end = frame_from(&mut seen, "stream.end").await;
            assert_eq!(end["rid"], 8);
            assert_eq!(end["error"], COULD_NOT_READ);
            say.send(Say::Frame(json!({ "t": "stream.read", "id": "f".repeat(32), "offset": 0, "length": 1, "rid": 9 }))).unwrap();
            let end = frame_from(&mut seen, "stream.end").await;
            assert_eq!((end["rid"].as_u64(), end["error"].as_str()), (Some(9), Some(STREAM_ENDED)));

            // Without a torrent engine, a status question and a start say so; a phone that is
            // not paired cannot start anything.
            say.send(Say::Frame(json!({ "t": "stream.status", "id": stream_id, "rid": 11 }))).unwrap();
            let state = frame_from(&mut seen, "stream.state").await;
            assert_eq!((state["rid"].as_u64(), state["error"].as_str()), (Some(11), Some(NO_ENGINE)));
            say.send(Say::Frame(json!({ "t": "stream.start", "id": "a".repeat(32), "phone": "p1", "magnet": "magnet:?xt=urn:btih:", "fileIdx": null, "filename": null }))).unwrap();
            let failed = frame_from(&mut seen, "stream.failed").await;
            assert_eq!(failed["id"], "a".repeat(32));
            assert_eq!(failed["message"], NO_ENGINE);
            say.send(Say::Frame(json!({ "t": "stream.start", "id": "b".repeat(32), "phone": "p9", "magnet": "magnet:?xt=urn:btih:", "fileIdx": null, "filename": null }))).unwrap();
            let failed = frame_from(&mut seen, "stream.failed").await;
            assert_eq!(failed["message"], UNPAIRED);

            // The relay ends the stream, and is told when the phone ends its own pairing.
            say.send(Say::Frame(json!({ "t": "stream.stop", "id": stream_id }))).unwrap();
            assert!(until(|| shared.streams.lock().unwrap().open.is_empty()).await);
            say.send(Say::Frame(json!({ "t": "phone.forgotten", "id": "p1" }))).unwrap();
            assert!(until(|| link.phones().is_empty()).await);
            assert!(!std::fs::read_to_string(folder.join(ENGINE_FILE)).unwrap().contains(&hash));

            // "Watch together" hosted here: the host asks for the room's file, and the relay
            // answers with the stream's address on it.
            let linker = link.clone();
            let sharing = tauri::async_runtime::spawn(async move {
                linker.share("SHARE1", "magnet:?xt=urn:btih:".to_owned(), Some(2), Some("Film.mkv".to_owned())).await
            });
            let asked = frame_from(&mut seen, "room.share").await;
            assert_eq!(
                (asked["room"].as_str(), asked["magnet"].as_str(), asked["fileIdx"].as_u64(), asked["filename"].as_str()),
                (Some("SHARE1"), Some("magnet:?xt=urn:btih:"), Some(2), Some("Film.mkv")),
            );
            let rid = asked["rid"].as_str().unwrap().to_owned();
            assert_eq!(rid.len(), 32);
            say.send(Say::Frame(json!({
                "t": "room.shared", "rid": rid, "id": "c".repeat(32), "size": 1234, "mime": "video/mp4",
                "indexAtEnd": true, "browserPlayable": true,
                "url": "https://tandem.axolet.com/engine/0123456789abcdef0123456789abcdef/media",
            }))).unwrap();
            let room_stream = tokio::time::timeout(Duration::from_secs(5), sharing).await.unwrap().unwrap().unwrap();
            assert_eq!((room_stream.id.as_str(), room_stream.size, room_stream.mime.as_str()), ("c".repeat(32).as_str(), 1234, "video/mp4"));
            assert_eq!(room_stream.browser.index_at_end, Some(true));
            assert_eq!(room_stream.browser.browser_playable, Some(true));
            assert!(room_stream.url.ends_with("/engine/0123456789abcdef0123456789abcdef/media"));
            // A room the computer does not host comes back as the relay's sentence.
            let linker = link.clone();
            let sharing = tauri::async_runtime::spawn(async move { linker.share("NOPE42", "magnet:?xt=urn:btih:".to_owned(), None, None).await });
            let asked = frame_from(&mut seen, "room.share").await;
            say.send(Say::Frame(json!({ "t": "room.shared", "rid": asked["rid"], "error": "This computer does not host that room." }))).unwrap();
            let refused = tokio::time::timeout(Duration::from_secs(5), sharing).await.unwrap().unwrap();
            assert!(matches!(refused, Err(message) if message == "This computer does not host that room."));
            // Leaving the player ends the room's stream, and a start of the room's own is
            // answered like any other.
            link.unshare(&"c".repeat(32));
            let ended = frame_from(&mut seen, "room.unshare").await;
            assert_eq!(ended["id"], "c".repeat(32));
            say.send(Say::Frame(json!({ "t": "stream.start", "id": "d".repeat(32), "phone": "room", "magnet": "magnet:?xt=urn:btih:", "fileIdx": null, "filename": null }))).unwrap();
            let failed = frame_from(&mut seen, "stream.failed").await;
            assert_eq!(failed["message"], NO_ENGINE);

            // A socket that ends takes the relay's streams with it; the next one says hello
            // again, with the phone the file still has.
            let hash = "b".repeat(64);
            say.send(Say::Frame(json!({ "t": "phone.paired", "phone": { "id": "p2", "tokenHash": hash, "name": "Pixel 8", "pairedAt": 9 } }))).unwrap();
            assert!(until(|| link.phones().len() == 1).await);
            insert_stream(&shared, &upstream, stream_id, "p2");
            insert_stream(&shared, &upstream, &"e".repeat(32), ROOM_OWNER);
            say.send(Say::Close).unwrap();
            assert!(until(|| !link.connected()).await);
            assert!(until(|| shared.streams.lock().unwrap().open.is_empty()).await);
            let hello = frame_from(&mut seen, "engine.hello").await;
            assert_eq!(hello["id"], id);
            assert_eq!(hello["secret"], secret);
            assert_eq!(hello["phones"], json!([{ "id": "p2", "tokenHash": hash, "name": "Pixel 8", "pairedAt": 9 }]));
            say.send(Say::Frame(json!({ "t": "engine.ready" }))).unwrap();
            assert!(until(|| link.connected()).await);

            // "Forget all phones" reaches the relay, and stopping ends the link for good.
            link.forget_phones().await.unwrap();
            frame_from(&mut seen, "phones.forget").await;
            assert!(link.phones().is_empty());
            assert!(!std::fs::read_to_string(folder.join(ENGINE_FILE)).unwrap().contains(&hash));
            link.stop().await;
            assert!(!link.connected());
            // Without a link there is nothing to share through.
            assert!(matches!(link.share("SHARE1", "magnet:?xt=urn:btih:".to_owned(), None, None).await, Err(message) if message == TURN_ON_FIRST));
            std::fs::remove_dir_all(&folder).unwrap();
        });
    }
}
