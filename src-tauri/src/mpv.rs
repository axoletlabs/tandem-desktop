//! Native libmpv playback for Windows.
//!
//! libmpv renders into its own child HWND inside the Tauri window. The window
//! handle is passed to mpv as `wid` before initialization, then mpv's child is
//! pushed to the bottom of the z-order so the transparent WebView2 surface (and
//! the React UI it paints) stays above the video. The Windows configuration sets
//! a black window background with zero alpha for WebView2. Windows ignores
//! the alpha for the native window itself, so an unavailable video frame leaves
//! black behind the controls. This is the same embedding
//! model documented by nini22P/tauri-plugin-libmpv; see
//! `vendor/libmpv-plugin/` for the MPL-2.0 reference files.
//!
//! libmpv2 calls the LGPL build of libmpv through a delayed DLL import.
//! Probe that DLL before creating a player so WebView playback remains available
//! when the runtime is absent.

use std::{
    collections::HashMap,
    ffi::{c_ulong, c_void},
    path::PathBuf,
    sync::{Arc, Mutex, MutexGuard, OnceLock},
    time::{Duration, Instant},
};

use libmpv2::Mpv;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State};

const LOAD_TIMEOUT: Duration = Duration::from_secs(30);
// How long an unpaused stream may run with its output still unconfigured
// before the UI stops waiting for a picture it will not get.
const UNFRAMED_LIMIT: Duration = Duration::from_secs(3);
// How long `load` waits for the core to unload the previous file before
// opening the next one anyway.
const UNLOAD_TIMEOUT: Duration = Duration::from_millis(1200);

fn check_runtime() -> bool {
    static LIBRARY: OnceLock<Option<libloading::Library>> = OnceLock::new();
    LIBRARY
        .get_or_init(|| {
            for path in library_candidates() {
                let Ok(library) = (unsafe { libloading::Library::new(&path) }) else {
                    continue;
                };
                // Read the client API version through the probe first, then
                // let go of the symbol before the library handle is stored.
                let api = match unsafe {
                    library.get::<unsafe extern "C" fn() -> c_ulong>(b"mpv_client_api_version\0")
                } {
                    Ok(version) => unsafe { version() },
                    Err(_) => continue,
                };
                if api >= libmpv2::MPV_CLIENT_API_VERSION
                    && api >> 16 == libmpv2::MPV_CLIENT_API_MAJOR
                {
                    // The loader resolves delay-loaded imports against the
                    // module already loaded under this base name.
                    return Some(library);
                }
            }
            None
        })
        .is_some()
}

fn library_candidates() -> Vec<PathBuf> {
    const LIBRARY: &str = "libmpv-2.dll";
    let mut paths = Vec::new();

    if let Some(path) = std::env::var_os("TANDEM_LIBMPV_PATH") {
        let path = PathBuf::from(path);
        let name_matches = path
            .file_name()
            .and_then(|name| name.to_str())
            .is_some_and(|name| name.eq_ignore_ascii_case(LIBRARY));
        if path.is_absolute() && name_matches {
            paths.push(path);
        }
    }

    if let Ok(executable) = std::env::current_exe() {
        if let Some(directory) = executable.parent() {
            paths.push(directory.join(LIBRARY));
            paths.push(directory.join("lib").join(LIBRARY));
            paths.push(directory.join("resources").join(LIBRARY));
            paths.push(directory.join("resources").join("lib").join(LIBRARY));
        }
    }

    // Dev builds run from target/debug or target/release; the checkout copy is
    // the most convenient place to drop the DLL while developing.
    let manifest = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    paths.push(manifest.join("lib").join(LIBRARY));
    paths.push(manifest.join("vendor").join("libmpv").join(LIBRARY));

    paths
}

#[derive(Clone, Default)]
pub struct MpvState(Arc<Mutex<Option<MpvInstance>>>);

impl MpvState {
    fn lock(&self) -> MutexGuard<'_, Option<MpvInstance>> {
        self.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

struct MpvInstance {
    context: Mpv,
    pending_url: Option<String>,
    pending_position: Option<f64>,
    pending_subtitles: Vec<VideoSubtitle>,
    subtitles_for: Option<String>,
    load_started: Option<Instant>,
    window_below: Option<i64>,
    awaiting_frame: bool,
    frame_shown: bool,
    unframed_since: Option<Instant>,
}

impl MpvInstance {
    fn create(window_handle: i64) -> Result<Self, String> {
        let context = Mpv::with_initializer(|options| {
            options.set_option("wid", window_handle)?;
            options.set_option("vo", "gpu")?;
            for (name, value) in [
                ("hwdec", "auto-safe"),
                ("idle", "yes"),
                ("keep-open", "yes"),
                ("force-window", "yes"),
                ("osc", "no"),
                ("osd-level", "0"),
                ("input-default-bindings", "no"),
                ("input-vo-keyboard", "no"),
                ("input-cursor", "no"),
                ("input-media-keys", "no"),
                ("focus-on", "never"),
                ("cursor-autohide", "no"),
                ("terminal", "no"),
                ("config", "no"),
                ("ytdl", "no"),
                ("hr-seek", "yes"),
                ("user-agent", "Tandem/0.1"),
            ] {
                let _ = options.set_option(name, value);
            }
            // Diagnostics, only while TANDEM_TIMINGS is on: mpv's own log and
            // operator-supplied options (TANDEM_MPV_OPTIONS="name=value ...").
            // Nothing here runs in a normal session.
            if crate::timing::enabled() {
                let log = std::env::temp_dir().join(format!("tandem-mpv-{}.log", std::process::id()));
                let _ = options.set_option("log-file", log.to_string_lossy().as_ref());
                let _ = options.set_option("msg-level", "all=v");
                for pair in std::env::var("TANDEM_MPV_OPTIONS").unwrap_or_default().split_whitespace() {
                    if let Some((name, value)) = pair.split_once('=') {
                        let _ = options.set_option(name, value);
                    }
                }
            }
            Ok(())
        }).map_err(|error| error.to_string())?;
        let _ = context.set_property("pause", true);
        let mut instance = Self {
            context,
            pending_url: None,
            pending_position: None,
            pending_subtitles: Vec::new(),
            subtitles_for: None,
            load_started: None,
            window_below: None,
            awaiting_frame: false,
            frame_shown: false,
            unframed_since: None,
        };
        instance.try_attach_below();
        Ok(instance)
    }

    fn load(&mut self, request: VideoLoad) -> Result<(), String> {
        self.pending_url = Some(request.url.clone());
        self.pending_position = request.position.filter(|position| *position > 0.0);
        self.pending_subtitles = request.subtitles;
        self.subtitles_for = None;
        self.load_started = Some(Instant::now());
        // The video output can recreate its child window on load. Let the
        // next snapshot put the new one back under the WebView.
        self.window_below = None;
        self.frame_shown = false;
        self.unframed_since = None;

        let _ = self.context.command("stop", &[]);
        // The core unloads the previous file on its own loop. Wait for idle so
        // the first snapshot after this call describes the new load and not the
        // old one's configured output, which would read as a frame already shown.
        let settle = Instant::now() + UNLOAD_TIMEOUT;
        while self.context.get_property::<bool>("idle-active").ok() != Some(true) {
            if Instant::now() >= settle {
                break;
            }
            std::thread::sleep(Duration::from_millis(4));
        }
        self.apply_headers(&request.headers);

        match self.pending_position {
            Some(position) => {
                let _ = self.context.set_property("start", position.to_string().as_str());
            }
            None => {
                let _ = self.context.set_property("start", "0");
            }
        }

        let autoplay = request.autoplay.unwrap_or(true);
        let _ = self.context.set_property("pause", if autoplay { "no" } else { "yes" });

        // The loopback server already buffers torrent pieces. Avoid waiting
        // for an extra network cache at startup or probing the far end of
        // a Matroska stream for its index before decoding the first frame.
        let local = request.url.starts_with("http://127.0.0.1:") && request.url.contains("/torrents/");
        for (name, value) in [
            ("cache-pause-initial", "no"),
            ("cache-pause-wait", if local { "0.35" } else { "1" }),
            ("demuxer-readahead-secs", "1"),
        ] {
            if self.context.set_property(name, value).is_err() && crate::timing::enabled() {
                crate::timing::mark(&format!("option-unavailable name={name}"));
            }
        }
        self.awaiting_frame = crate::timing::enabled();
        crate::timing::mark("mpv-load");
        // Per-file options are restored by mpv even on a source switch. Its
        // built-in probe size cannot be restored by setting the property to 0.
        // mpv 0.38+ places the insertion index before the option list.
        let load = if local {
            self.context.command("loadfile", &[&request.url, "replace", "-1", concat!(
                "demuxer-lavf-probesize=262144,",
                "demuxer-lavf-analyzeduration=0.5,",
                "demuxer-mkv-probe-video-duration=no"
            )])
        } else {
            self.context.command("loadfile", &[&request.url, "replace"])
        };
        load.map_err(|error| error.to_string())?;
        Ok(())
    }

    fn apply_headers(&self, headers: &HashMap<String, String>) {
        let mut fields = Vec::new();
        let mut user_agent = None;
        let mut referrer = None;

        // Clear values from the previous load first. Streams from different
        // addons must not inherit each other's identity headers.
        let _ = self.context.set_property("user-agent", "Tandem/0.1");
        let _ = self.context.set_property("referrer", "");

        for (name, value) in headers {
            let name = name.trim();
            if name.is_empty() {
                continue;
            }
            let value = value.replace(['\r', '\n'], " ");
            if name.eq_ignore_ascii_case("user-agent") {
                user_agent = Some(value);
            } else if name.eq_ignore_ascii_case("referer") || name.eq_ignore_ascii_case("referrer") {
                referrer = Some(value);
            } else {
                // `http-header-fields` is a comma separated list option. A
                // backslash before the comma keeps it inside the value.
                fields.push(format!("{name}: {}", value.replace(',', "\\,")));
            }
        }

        if let Some(value) = user_agent {
            let _ = self.context.set_property("user-agent", value.as_str());
        }
        if let Some(value) = referrer {
            let _ = self.context.set_property("referrer", value.as_str());
        }
        let _ = self.context.set_property("http-header-fields", fields.join(",").as_str());
    }

    fn apply_pending_subtitles(&mut self) {
        if self.subtitles_for == self.pending_url {
            return;
        }
        let Some(url) = self.pending_url.clone() else {
            return;
        };

        let subtitles = self.pending_subtitles.clone();
        for subtitle in &subtitles {
            let mut args = vec![subtitle.url.as_str(), "auto"];
            let label = if subtitle.label.is_empty() {
                subtitle.id.as_str()
            } else {
                subtitle.label.as_str()
            };
            if !label.is_empty() || subtitle.language.is_some() {
                args.push(label);
                if let Some(language) = subtitle.language.as_deref() {
                    args.push(language);
                }
            }
            let _ = self.context.command("sub-add", &args);
        }

        self.subtitles_for = Some(url);
    }

    fn try_attach_below(&mut self) {
        let Some(window) = self.context.get_property::<i64>("window-id").ok().filter(|id| *id > 0) else {
            return;
        };
        if self.window_below != Some(window) {
            windows::set_bottom(window);
            self.window_below = Some(window);
        }
    }

    fn snapshot(&mut self) -> MpvSnapshot {
        let started = Instant::now();
        self.try_attach_below();
        let context = &self.context;

        let idle = context.get_property::<bool>("idle-active").ok().unwrap_or(true);
        let path = context.get_property::<String>("path").ok().unwrap_or_default();
        let duration = context.get_property::<f64>("duration").ok()
            .filter(|duration| duration.is_finite() && *duration > 0.0)
            .unwrap_or(0.0);
        let ended = context.get_property::<bool>("eof-reached").ok().unwrap_or(false);
        // mpv leaves idle-active false as soon as a file is being opened.
        // Wait for real metadata, a decoded frame, or measurable progress so
        // the UI does not show playback controls over an empty window.
        let width = context.get_property::<i64>("video-params/w").ok().unwrap_or(0);
        let mut position = context.get_property::<f64>("time-pos").ok()
            .filter(|position| position.is_finite())
            .unwrap_or(0.0)
            .max(0.0);
        let ready = !idle
            && !path.is_empty()
            && (duration > 0.0 || width > 0 || ended || position > 0.0);

        if self.awaiting_frame {
            let cache = context.get_property::<f64>("demuxer-cache-duration").unwrap_or(-1.0);
            let buffering = context.get_property::<bool>("paused-for-cache").unwrap_or(false);
            crate::timing::mark(&format!(
                "probe idle={idle} ready={ready} width={width} pos={position:.3} cache={cache:.3} buffering={buffering}"
            ));
        }

        // The bundled mpv has no video-pts property. Sample configured video
        // output and an advancing clock, including black opening frames.
        if self.awaiting_frame && ready && position > 0.0
            && context.get_property::<i64>("video-out-params/dw").is_ok_and(|w| w > 0)
        {
            self.awaiting_frame = false;
            crate::timing::mark("first-frame");
        }
        if ready {
            if let Some(target) = self.pending_position.take() {
                if (position - target).abs() > 1.5 {
                    let _ = context.command("seek", &[&target.to_string(), "absolute"]);
                }
            }
            self.load_started = None;
            self.apply_pending_subtitles();
        }

        // A slow swarm can still deliver a frame. Keep polling and remove
        // the delay notice as soon as this load becomes playable.
        let delayed = self.load_started.is_some_and(|start| start.elapsed() > LOAD_TIMEOUT);

        if position == 0.0 && ended && duration > 0.0 {
            position = duration;
        }

        let context = &self.context;
        let paused = context.get_property::<bool>("pause").ok().unwrap_or(true);
        let paused_for_cache = context.get_property::<bool>("paused-for-cache").ok().unwrap_or(false);

        // The UI keeps the title's art up until a picture is on screen, so the
        // poster never gives way to a blank window while decoders come up. A
        // paused start shows its held frame without a clock, so it counts as
        // soon as the output is configured.
        if ready && !self.frame_shown {
            let output = context.get_property::<i64>("video-out-params/dw").is_ok_and(|w| w > 0);
            let running = !paused && !ended && !paused_for_cache;
            self.unframed_since = if running {
                Some(self.unframed_since.unwrap_or_else(Instant::now))
            } else {
                None
            };
            let stalled = self.unframed_since.is_some_and(|since| since.elapsed() > UNFRAMED_LIMIT);
            if (output && (running || paused || ended)) || stalled || without_video(context) {
                self.frame_shown = true;
            }
        }

        // An unpaused stream that has shown nothing yet is still starting. Until
        // then it reads as buffering, never as a pause button over a blank window.
        let buffering = paused_for_cache || (ready && !self.frame_shown && !paused && !ended);
        let playing = ready && !paused && !ended && !buffering;

        let cache_end = context.get_property::<f64>("demuxer-cache-time").ok()
            .filter(|time| time.is_finite() && *time > 0.0)
            .unwrap_or(0.0);
        let buffered = if ready && cache_end > 0.0 {
            vec![TimeRange {
                start: 0.0,
                end: if duration > 0.0 {
                    cache_end.min(duration)
                } else {
                    cache_end
                },
            }]
        } else {
            Vec::new()
        };

        let volume = context.get_property::<f64>("volume").ok()
            .filter(|volume| volume.is_finite())
            .unwrap_or(100.0)
            .clamp(0.0, 100.0)
            / 100.0;
        let muted = context.get_property::<bool>("mute").ok().unwrap_or(false);

        let tracks = if ready {
            self.track_list()
        } else {
            Vec::new()
        };

        let snapshot = MpvSnapshot {
            ready,
            frame: self.frame_shown,
            playing,
            buffering,
            ended,
            position,
            duration,
            buffered,
            volume,
            muted,
            tracks,
            delayed,
        };
        // A slow poll means the player core did not answer; name it in the log.
        if crate::timing::enabled() && started.elapsed() > Duration::from_millis(200) {
            crate::timing::mark(&format!("snapshot-slow us={}", started.elapsed().as_micros()));
        }
        snapshot
    }

    fn track_list(&self) -> Vec<VideoTrack> {
        let count = self.context.get_property::<i64>("track-list/count").ok()
            .unwrap_or(0)
            .clamp(0, 128);
        let mut tracks = Vec::new();
        let mut audio = 0;
        let mut subtitle = 0;

        for index in 0..count {
            let prefix = format!("track-list/{index}");
            let kind = self.context.get_property::<String>(&format!("{prefix}/type")).ok()
                .unwrap_or_default();
            let kind = match kind.as_str() {
                "audio" => {
                    audio += 1;
                    "audio"
                }
                "sub" => {
                    subtitle += 1;
                    "subtitle"
                }
                _ => continue,
            };

            let id = self.context.get_property::<String>(&format!("{prefix}/id")).ok()
                .unwrap_or_default();
            if id.is_empty() {
                continue;
            }
            let language = self.context.get_property::<String>(&format!("{prefix}/lang")).ok()
                .filter(|language| !language.is_empty());
            let title = self.context.get_property::<String>(&format!("{prefix}/title")).ok()
                .filter(|title| !title.is_empty());
            let label = title.unwrap_or_else(|| {
                if kind == "audio" {
                    format!("Audio {audio}")
                } else {
                    format!("Subtitle {subtitle}")
                }
            });
            let selected = self.context.get_property::<bool>(&format!("{prefix}/selected")).ok()
                .unwrap_or(false);

            tracks.push(VideoTrack {
                id,
                kind: kind.to_string(),
                label,
                language,
                selected,
            });
        }

        tracks
    }
}

/// True once the loaded file has tracks but no selected video track among them,
/// so there is no picture for the UI to wait for.
fn without_video(context: &Mpv) -> bool {
    let count = context.get_property::<i64>("track-list/count").ok().unwrap_or(0);
    count > 0 && !(0..count).any(|index| {
        let kind = context.get_property::<String>(&format!("track-list/{index}/type")).ok();
        kind.as_deref() == Some("video")
            && context.get_property::<bool>(&format!("track-list/{index}/selected")).ok().unwrap_or(false)
    })
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoLoad {
    pub url: String,
    #[serde(default)]
    pub headers: HashMap<String, String>,
    #[serde(default)]
    pub autoplay: Option<bool>,
    #[serde(default)]
    pub position: Option<f64>,
    #[serde(default)]
    pub subtitles: Vec<VideoSubtitle>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoSubtitle {
    #[serde(default)]
    pub id: String,
    pub url: String,
    #[serde(default)]
    pub label: String,
    #[serde(default)]
    pub language: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TimeRange {
    pub start: f64,
    pub end: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoTrack {
    pub id: String,
    pub kind: String,
    pub label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub language: Option<String>,
    pub selected: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MpvSnapshot {
    pub ready: bool,
    /// The video output has presented a frame for the current load.
    pub frame: bool,
    pub playing: bool,
    pub buffering: bool,
    pub ended: bool,
    pub position: f64,
    pub duration: f64,
    pub buffered: Vec<TimeRange>,
    pub volume: f64,
    pub muted: bool,
    pub tracks: Vec<VideoTrack>,
    pub delayed: bool,
}

impl Default for MpvSnapshot {
    fn default() -> Self {
        Self {
            ready: false,
            frame: false,
            playing: false,
            buffering: false,
            ended: false,
            position: 0.0,
            duration: 0.0,
            buffered: Vec::new(),
            volume: 1.0,
            muted: false,
            tracks: Vec::new(),
            delayed: false,
        }
    }
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubtitleStyleRequest {
    #[serde(default)]
    pub foreground: String,
    #[serde(default)]
    pub background_color: String,
    #[serde(default)]
    pub background_opacity: Option<f64>,
    #[serde(default)]
    pub font: String,
    #[serde(default)]
    pub weight: String,
    #[serde(default)]
    pub edge: String,
    #[serde(default)]
    pub scale: Option<f64>,
    #[serde(default)]
    pub position: Option<f64>,
    #[serde(default)]
    pub alignment: String,
    #[serde(default)]
    pub edge_color: String,
    #[serde(default)]
    pub edge_size: Option<f64>,
}

#[tauri::command]
pub async fn mpv_available() -> bool {
    check_runtime()
}

#[tauri::command]
pub async fn mpv_init(
    app: AppHandle,
    state: State<'_, MpvState>,
    window_label: String,
) -> Result<(), String> {
    let mut instance = state.lock();
    if instance.is_some() {
        return Ok(());
    }

    if !check_runtime() {
        return Err("The Windows libmpv playback runtime is unavailable.".to_string());
    }
    let window = app
        .get_webview_window(&window_label)
        .ok_or_else(|| format!("Tandem window '{window_label}' was not found."))?;
    let handle = window
        .hwnd()
        .map_err(|error| format!("Could not read the Tandem window handle: {error}"))?;
    let window_handle = handle.0 as i64;
    *instance = Some(MpvInstance::create(window_handle)?);
    Ok(())
}

#[tauri::command]
pub async fn mpv_load(state: State<'_, MpvState>, request: VideoLoad) -> Result<(), String> {
    let mut instance = state.lock();
    let instance = instance
        .as_mut()
        .ok_or_else(|| "Native mpv is not initialized.".to_string())?;
    instance.load(request)
}

#[tauri::command]
pub async fn mpv_play(state: State<'_, MpvState>) -> Result<(), String> {
    let mut instance = state.lock();
    let instance = instance
        .as_mut()
        .ok_or_else(|| "Native mpv is not initialized.".to_string())?;

    if instance.context.get_property::<bool>("eof-reached").ok().unwrap_or(false) {
        let _ = instance.context.command("seek", &["0", "absolute"]);
    }
    instance.context.set_property("pause", "no").map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn mpv_pause(state: State<'_, MpvState>) -> Result<(), String> {
    let mut instance = state.lock();
    let instance = instance
        .as_mut()
        .ok_or_else(|| "Native mpv is not initialized.".to_string())?;
    instance.context.set_property("pause", "yes").map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn mpv_seek(state: State<'_, MpvState>, seconds: f64) -> Result<(), String> {
    if !seconds.is_finite() {
        return Err("Seek position must be a finite number.".to_string());
    }
    let mut instance = state.lock();
    let instance = instance
        .as_mut()
        .ok_or_else(|| "Native mpv is not initialized.".to_string())?;
    instance.context.command("seek", &[&seconds.max(0.0).to_string(), "absolute"]).map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn mpv_set_rate(state: State<'_, MpvState>, rate: f64) -> Result<(), String> {
    if !rate.is_finite() || rate <= 0.0 {
        return Err("Playback rate must be greater than zero.".to_string());
    }
    let mut instance = state.lock();
    let instance = instance
        .as_mut()
        .ok_or_else(|| "Native mpv is not initialized.".to_string())?;
    instance.context.set_property("speed", rate.clamp(0.01, 100.0).to_string().as_str()).map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn mpv_set_volume(state: State<'_, MpvState>, volume: f64) -> Result<(), String> {
    if !volume.is_finite() {
        return Err("Volume must be a finite number.".to_string());
    }
    let mut instance = state.lock();
    let instance = instance
        .as_mut()
        .ok_or_else(|| "Native mpv is not initialized.".to_string())?;
    instance.context.set_property("volume",
        volume.clamp(0.0, 1.0) * 100.0,
    ).map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn mpv_set_muted(state: State<'_, MpvState>, muted: bool) -> Result<(), String> {
    let mut instance = state.lock();
    let instance = instance
        .as_mut()
        .ok_or_else(|| "Native mpv is not initialized.".to_string())?;
    instance.context.set_property("mute", if muted { "yes" } else { "no" }).map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn mpv_select_track(
    state: State<'_, MpvState>,
    kind: String,
    id: Option<String>,
) -> Result<(), String> {
    let property = match kind.as_str() {
        "audio" => "aid",
        "subtitle" => "sid",
        _ => return Err(format!("Unknown track kind '{kind}'.")),
    };
    let mut instance = state.lock();
    let instance = instance
        .as_mut()
        .ok_or_else(|| "Native mpv is not initialized.".to_string())?;
    let value = id
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty() && *value != "no")
        .unwrap_or("no");
    instance.context.set_property(property, value).map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn mpv_set_subtitle_style(
    state: State<'_, MpvState>,
    style: SubtitleStyleRequest,
) -> Result<(), String> {
    let mut instance = state.lock();
    let instance = instance
        .as_mut()
        .ok_or_else(|| "Native mpv is not initialized.".to_string())?;
    apply_subtitle_style(&instance.context, &style)
}

// Windows can discard the paused swap chain during a fullscreen transition.
// Invalidate mpv's OSD with a zero-width glyph to present its retained frame
// without seeking, resuming sound or changing the room clock.
#[tauri::command]
pub async fn mpv_redraw(state: State<'_, MpvState>) -> Result<(), String> {
    let instance = state.lock();
    let Some(player) = instance.as_ref() else {
        return Ok(());
    };
    player.context.command("show-text", &["\u{200b}", "100", "0"])
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn mpv_state(state: State<'_, MpvState>) -> Result<MpvSnapshot, String> {
    let mut instance = state.lock();
    let Some(instance) = instance.as_mut() else {
        return Ok(MpvSnapshot::default());
    };
    Ok(instance.snapshot())
}

#[tauri::command]
pub async fn mpv_close(state: State<'_, MpvState>) -> Result<(), String> {
    let mut instance = state.lock();
    if let Some(player) = instance.take() {
        let output = player.context.get_property::<i64>("window-id").ok()
            .filter(|window| *window > 0)
            .or(player.window_below);
        if let Some(window) = output {
            windows::hide(window);
        }
        // The wrapper drops only its client handle. Explicitly quit the core so
        // its child cannot remain painted underneath the next player.
        let _ = player.context.command("quit", &[]);
    }
    Ok(())
}

fn apply_subtitle_style(
    context: &Mpv,
    style: &SubtitleStyleRequest,
) -> Result<(), String> {
    let edge_size = style.edge_size.unwrap_or(2.0).clamp(0.0, 20.0);
    let scale = style.scale.unwrap_or(1.0).clamp(0.05, 10.0);
    // SubtitleStyle.position is 0 at the top of the screen and 100 at the
    // bottom. mpv's sub-pos uses the same direction: 0 is the top and 100 is
    // its usual bottom margin, so the value maps directly.
    let position = style.position.unwrap_or(91.0).clamp(0.0, 100.0);
    let alignment = match style.alignment.as_str() {
        "start" => "left",
        "end" => "right",
        _ => "center",
    };
    let font = match style.font.as_str() {
        "serif" => "Georgia",
        "mono" => "Consolas",
        "rounded" => "Candara",
        _ => "Segoe UI",
    };
    let (border_size, shadow_offset) = match style.edge.as_str() {
        "none" => (0.0, 0.0),
        "shadow" => (0.0, edge_size),
        "raised" => (edge_size, edge_size * 0.8),
        _ => (edge_size, 0.0),
    };

    let foreground = rgba_numeric(&style.foreground, (255, 255, 255), 1.0);
    let outline = rgba_numeric(&style.edge_color, (0, 0, 0), 1.0);
    let shadow = rgba_numeric(&style.edge_color, (0, 0, 0), 0.75);
    let background = subtitle_background(style);

    // mpv's sub-scale is a multiplier. It uses percentage positions and
    // applies the style to ASS subtitles only when overriding is forced.
    let mut properties = vec![
        ("sub-color", foreground),
        ("sub-outline-color", outline.clone()),
        ("sub-font", font.to_string()),
        ("sub-bold", if style.weight == "bold" { "yes" } else { "no" }.to_string()),
        ("sub-scale", format!("{scale:.2}")),
        ("sub-pos", format!("{position:.4}")),
        ("sub-align-x", alignment.to_string()),
        ("sub-align-y", "bottom".to_string()),
        ("sub-ass-override", "force".to_string()),
        ("sub-outline-size", format!("{border_size:.4}")),
        ("sub-shadow-offset", format!("{shadow_offset:.4}")),
    ];

    // A visible subtitle background replaces the outline with a box. Without
    // one, mpv's shadow slot carries the edge colour instead.
    match background {
        Some(color) => {
            properties.push(("sub-back-color", color));
            properties.push(("sub-border-style", "background-box".to_string()));
        }
        None => {
            properties.push(("sub-back-color", shadow));
            properties.push(("sub-border-style", "outline-and-shadow".to_string()));
        }
    }

    // Legacy option names used by older libmpv builds. A build that does not
    // know them ignores the individual assignments.
    properties.push(("sub-border-color", outline));
    properties.push(("sub-border-size", format!("{border_size:.4}")));

    for (name, value) in properties {
        let _ = context.set_property(name, value.as_str());
    }
    Ok(())
}

fn subtitle_background(style: &SubtitleStyleRequest) -> Option<String> {
    let opacity = style.background_opacity.unwrap_or(0.0).clamp(0.0, 1.0);
    if opacity <= 0.005 {
        return None;
    }
    let (red, green, blue, _) = parse_css_color(&style.background_color)?;
    Some(format!(
        "{:.4}/{:.4}/{:.4}/{opacity:.4}",
        red as f64 / 255.0,
        green as f64 / 255.0,
        blue as f64 / 255.0
    ))
}

fn rgba_numeric(value: &str, fallback: (u8, u8, u8), alpha: f64) -> String {
    let (red, green, blue, _) =
        parse_css_color(value).unwrap_or((fallback.0, fallback.1, fallback.2, 255));
    format!(
        "{:.4}/{:.4}/{:.4}/{:.4}",
        red as f64 / 255.0,
        green as f64 / 255.0,
        blue as f64 / 255.0,
        alpha.clamp(0.0, 1.0)
    )
}

fn parse_css_color(value: &str) -> Option<(u8, u8, u8, u8)> {
    let value = value.trim();
    if value.is_empty() {
        return None;
    }
    if let Some(hex) = value.strip_prefix('#') {
        if !hex.is_ascii() {
            return None;
        }
        return match hex.len() {
            3 => {
                let red = u8::from_str_radix(&hex[0..1], 16).ok()? * 17;
                let green = u8::from_str_radix(&hex[1..2], 16).ok()? * 17;
                let blue = u8::from_str_radix(&hex[2..3], 16).ok()? * 17;
                Some((red, green, blue, 255))
            }
            4 => {
                let red = u8::from_str_radix(&hex[0..1], 16).ok()? * 17;
                let green = u8::from_str_radix(&hex[1..2], 16).ok()? * 17;
                let blue = u8::from_str_radix(&hex[2..3], 16).ok()? * 17;
                let alpha = u8::from_str_radix(&hex[3..4], 16).ok()? * 17;
                Some((red, green, blue, alpha))
            }
            6 => {
                let red = u8::from_str_radix(&hex[0..2], 16).ok()?;
                let green = u8::from_str_radix(&hex[2..4], 16).ok()?;
                let blue = u8::from_str_radix(&hex[4..6], 16).ok()?;
                Some((red, green, blue, 255))
            }
            8 => {
                let red = u8::from_str_radix(&hex[0..2], 16).ok()?;
                let green = u8::from_str_radix(&hex[2..4], 16).ok()?;
                let blue = u8::from_str_radix(&hex[4..6], 16).ok()?;
                let alpha = u8::from_str_radix(&hex[6..8], 16).ok()?;
                Some((red, green, blue, alpha))
            }
            _ => None,
        };
    }

    let lower = value.to_ascii_lowercase();
    if lower == "transparent" {
        return Some((0, 0, 0, 0));
    }
    if let Some(rgb) = lower.strip_prefix("rgb(").and_then(|value| value.strip_suffix(')')) {
        return parse_rgb_components(rgb, 255);
    }
    if let Some(rgba) = lower.strip_prefix("rgba(").and_then(|value| value.strip_suffix(')')) {
        return parse_rgb_components(rgba, 255);
    }

    let named = match lower.as_str() {
        "black" => (0, 0, 0),
        "white" => (255, 255, 255),
        "red" => (255, 0, 0),
        "green" => (0, 128, 0),
        "lime" => (0, 255, 0),
        "blue" => (0, 0, 255),
        "yellow" => (255, 255, 0),
        "cyan" | "aqua" => (0, 255, 255),
        "magenta" | "fuchsia" => (255, 0, 255),
        "gray" | "grey" => (128, 128, 128),
        "silver" => (192, 192, 192),
        "orange" => (255, 165, 0),
        _ => return None,
    };
    Some((named.0, named.1, named.2, 255))
}

fn parse_rgb_components(value: &str, max: u16) -> Option<(u8, u8, u8, u8)> {
    let normalized = value.replace(',', " ").replace('/', " ");
    let parts: Vec<&str> = normalized.split_whitespace().collect();
    if parts.len() < 3 {
        return None;
    }
    let component = |part: &str| -> Option<u8> {
        if let Some(percent) = part.strip_suffix('%') {
            let percent: f64 = percent.parse().ok()?;
            Some((percent.clamp(0.0, 100.0) * max as f64 / 100.0).round() as u8)
        } else {
            let number: f64 = part.parse().ok()?;
            Some(number.clamp(0.0, max as f64).round() as u8)
        }
    };
    let red = component(parts[0])?;
    let green = component(parts[1])?;
    let blue = component(parts[2])?;
    let alpha = parts
        .get(3)
        .map(|part| {
            if let Some(percent) = part.strip_suffix('%') {
                percent
                    .parse::<f64>()
                    .map(|value| (value.clamp(0.0, 100.0) * 2.55).round() as u8)
                    .unwrap_or(255)
            } else {
                part.parse::<f64>()
                    .map(|value| (value.clamp(0.0, 1.0) * 255.0).round() as u8)
                    .unwrap_or(255)
            }
        })
        .unwrap_or(255);
    Some((red, green, blue, alpha))
}

mod windows {
    use super::c_void;

    const SWP_NOSIZE: u32 = 0x0001;
    const SWP_NOMOVE: u32 = 0x0002;
    const SWP_NOACTIVATE: u32 = 0x0010;
    const SWP_ASYNCWINDOWPOS: u32 = 0x4000;
    const HWND_BOTTOM: isize = 1;

    #[link(name = "user32")]
    unsafe extern "system" {
        fn ShowWindowAsync(window: *mut c_void, command: i32) -> i32;

        fn SetWindowPos(
            window: *mut c_void,
            insert_after: *mut c_void,
            x: i32,
            y: i32,
            width: i32,
            height: i32,
            flags: u32,
        ) -> i32;
    }

    pub fn hide(window: i64) {
        const SW_HIDE: i32 = 0;
        unsafe {
            let _ = ShowWindowAsync(window as usize as *mut c_void, SW_HIDE);
        }
    }

    pub fn set_bottom(window: i64) {
        if window <= 0 {
            return;
        }
        unsafe {
            let _ = SetWindowPos(
                window as usize as *mut c_void,
                HWND_BOTTOM as usize as *mut c_void,
                0,
                0,
                0,
                0,
                SWP_NOSIZE | SWP_NOMOVE | SWP_NOACTIVATE | SWP_ASYNCWINDOWPOS,
            );
        }
    }
}
