//! LAN sharing for HTTP progressive media.
//!
//! One lease owns one loopback/HTTP upstream, one IPv4-all-interface listener on an ephemeral
//! port, and one random token. Guests can only GET or HEAD
//! `http://<advertised host>:<port>/stream/<uuid>`; they never see or choose the upstream and
//! cannot inject headers beyond `Range` and `If-Range`.
//!
//! The player shares public HTTPS streams directly. For HTTP media, only the fixed upstream
//! selected by the host and its redirects are eligible for fetching.

use std::{
    collections::HashMap,
    net::{Ipv4Addr, SocketAddrV4},
    sync::{Arc, Mutex},
    time::Duration,
};

use axum::{
    body::Body,
    extract::{Path, State as AxumState},
    http::{header, HeaderMap, HeaderName, HeaderValue, Method, StatusCode},
    response::{IntoResponse, Response},
    routing::any,
    Router,
};
use serde::Serialize;
use tauri::State;
use tokio::{
    net::TcpListener,
    sync::{watch, Semaphore},
};
use uuid::Uuid;

const MAX_UPSTREAM_URL_BYTES: usize = 8 * 1024;
const MAX_FORWARDED_HEADER_BYTES: usize = 512;
const MAX_CONCURRENT_REQUESTS: usize = 20;
const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const READ_TIMEOUT: Duration = Duration::from_secs(60);
const CLOSE_GRACE: Duration = Duration::from_secs(2);

/// Tauri managed state. Every `lan_media_open` call adds one independent lease.
#[derive(Default)]
pub struct LanMedia {
    leases: Mutex<HashMap<String, Lease>>,
}

struct Lease {
    cancel: watch::Sender<bool>,
    server: tauri::async_runtime::JoinHandle<()>,
}

/// The only value exposed to the webview and the room frame.
#[derive(Serialize)]
pub struct LanMediaLease {
    id: String,
    url: String,
}

/// One proxy's fixed upstream and limits. The "Use my computer" server mounts the same
/// [`forward`] handler for a phone's torrent stream; it never listens on its own.
pub(crate) struct RouteState {
    pub(crate) token: String,
    source: reqwest::Url,
    client: reqwest::Client,
    slots: Arc<Semaphore>,
    cancel: watch::Receiver<bool>,
}

/// A prepared range proxy: callers mount [`forward`] on their own listener.
pub(crate) struct Proxy {
    pub(crate) route: Arc<RouteState>,
    /// Turning this on ends every request the proxy is serving.
    pub(crate) cancel: watch::Sender<bool>,
}

pub(crate) fn proxy(url: &str, token: String) -> Result<Proxy, String> {
    let source = upstream_url(url)?;
    let client = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::limited(5))
        .referer(false)
        .http1_only()
        .no_gzip()
        .no_brotli()
        .no_deflate()
        .no_zstd()
        .connect_timeout(CONNECT_TIMEOUT)
        .read_timeout(READ_TIMEOUT)
        .build()
        .map_err(|_| "The media source could not be prepared.".to_string())?;
    let (cancel, cancel_rx) = watch::channel(false);
    Ok(Proxy {
        route: Arc::new(RouteState {
            token,
            source,
            client,
            slots: Arc::new(Semaphore::new(MAX_CONCURRENT_REQUESTS)),
            cancel: cancel_rx,
        }),
        cancel,
    })
}

#[tauri::command]
pub async fn lan_media_open(
    url: String,
    host: String,
    state: State<'_, LanMedia>,
) -> Result<LanMediaLease, String> {
    let id = Uuid::new_v4().to_string();
    let proxy = proxy(&url, id.clone())?;

    let listener = TcpListener::bind(SocketAddrV4::new(Ipv4Addr::UNSPECIFIED, 0))
        .await
        .map_err(|_| "Could not start the LAN media share.".to_string())?;
    let port = listener
        .local_addr()
        .map_err(|_| "Could not start the LAN media share.".to_string())?
        .port();

    let app = Router::new()
        .route("/stream/{token}", any(stream))
        .with_state(proxy.route.clone());

    let mut shutdown = proxy.route.cancel.clone();
    let server = tauri::async_runtime::spawn(async move {
        let _ = axum::serve(listener, app)
            .with_graceful_shutdown(async move {
                let _ = shutdown.changed().await;
            })
            .await;
    });

    state.leases.lock().unwrap().insert(
        id.clone(),
        Lease {
            cancel: proxy.cancel,
            server,
        },
    );

    let host = advertised_host(&host);
    Ok(LanMediaLease {
        url: format!("http://{host}:{port}/stream/{id}"),
        id,
    })
}

#[tauri::command]
pub async fn lan_media_close(
    id: String,
    state: State<'_, LanMedia>,
) -> Result<(), String> {
    let lease = state.leases.lock().unwrap().remove(&id);
    let Some(mut lease) = lease else {
        return Ok(());
    };
    // Closing wakes each request and drops its upstream response and permit.
    let _ = lease.cancel.send(true);
    if tokio::time::timeout(CLOSE_GRACE, &mut lease.server).await.is_err() {
        lease.server.abort();
        let _ = lease.server.await;
    }
    Ok(())
}

async fn stream(
    AxumState(state): AxumState<Arc<RouteState>>,
    Path(token): Path<String>,
    method: Method,
    headers: HeaderMap,
) -> Response {
    forward(state, &token, method, headers).await
}

/// Answers one media request for `state`, as long as `token` is that proxy's own.
pub(crate) async fn forward(
    state: Arc<RouteState>,
    token: &str,
    method: Method,
    headers: HeaderMap,
) -> Response {
    if token != state.token {
        return StatusCode::NOT_FOUND.into_response();
    }
    if method != Method::GET && method != Method::HEAD {
        return StatusCode::METHOD_NOT_ALLOWED.into_response();
    }
    let Ok(permit) = state.slots.clone().try_acquire_owned() else {
        return StatusCode::SERVICE_UNAVAILABLE.into_response();
    };

    let mut cancel = state.cancel.clone();
    let range = media_header(&headers, header::RANGE);
    let if_range = media_header(&headers, header::IF_RANGE);
    let upstream_method = if method == Method::HEAD {
        reqwest::Method::HEAD
    } else {
        reqwest::Method::GET
    };
    let mut request = state
        .client
        .request(upstream_method, state.source.clone())
        .header(header::ACCEPT_ENCODING, "identity")
        .header(header::CACHE_CONTROL, "no-cache");
    if let Some(range) = range {
        request = request.header(header::RANGE, range);
    }
    if let Some(if_range) = if_range {
        request = request.header(header::IF_RANGE, if_range);
    }

    let upstream = tokio::select! {
        _ = cancel.changed() => return StatusCode::SERVICE_UNAVAILABLE.into_response(),
        result = request.send() => match result {
            Ok(response) => response,
            Err(_) => return StatusCode::BAD_GATEWAY.into_response(),
        },
    };

    let status = upstream.status();
    if status == StatusCode::RANGE_NOT_SATISFIABLE {
        let mut response = StatusCode::RANGE_NOT_SATISFIABLE.into_response();
        if let Some(value) = upstream.headers().get(header::CONTENT_RANGE) {
            response.headers_mut().insert(header::CONTENT_RANGE, value.clone());
        }
        return response;
    }
    if status != StatusCode::OK && status != StatusCode::PARTIAL_CONTENT {
        return StatusCode::BAD_GATEWAY.into_response();
    }

    let mut response = Response::new(Body::empty());
    *response.status_mut() = status;
    copy_metadata(&upstream, response.headers_mut());

    if method == Method::HEAD {
        drop(permit);
        return response;
    }

    *response.body_mut() = Body::from_stream(async_stream::stream! {
        let _permit = permit;
        let mut upstream = upstream;
        loop {
            let chunk = tokio::select! {
                biased;
                _ = cancel.changed() => break,
                result = upstream.chunk() => result,
            };
            match chunk {
                Ok(Some(bytes)) => yield Ok::<_, std::io::Error>(bytes),
                Ok(None) => break,
                Err(_) => {
                    yield Err(std::io::Error::other("The media source stopped."));
                    break;
                }
            }
        }
    });
    response
}

fn copy_metadata(upstream: &reqwest::Response, output: &mut HeaderMap) {
    for name in [
        header::CONTENT_TYPE,
        header::CONTENT_ENCODING,
        header::CONTENT_LENGTH,
        header::CONTENT_RANGE,
        header::ACCEPT_RANGES,
        header::ETAG,
        header::LAST_MODIFIED,
    ] {
        if let Some(value) = upstream.headers().get(&name) {
            output.insert(name, value.clone());
        }
    }
}

fn media_header(headers: &HeaderMap, name: HeaderName) -> Option<HeaderValue> {
    let value = headers.get(name)?;
    if value.len() > MAX_FORWARDED_HEADER_BYTES {
        return None;
    }
    if !value.as_bytes().iter().all(|byte| byte.is_ascii() && !byte.is_ascii_control()) {
        return None;
    }
    Some(value.clone())
}

fn upstream_url(raw: &str) -> Result<reqwest::Url, String> {
    let raw = raw.trim();
    if raw.is_empty() || raw.len() > MAX_UPSTREAM_URL_BYTES {
        return Err("The media source is invalid.".to_string());
    }
    let mut url = reqwest::Url::parse(raw).map_err(|_| "The media source is invalid.".to_string())?;
    if url.scheme() != "http" {
        return Err("Only HTTP media can be shared on the LAN.".to_string());
    }
    if url.host().is_none() || url.port() == Some(0) {
        return Err("The media source is invalid.".to_string());
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("The media source is invalid.".to_string());
    }
    url.set_fragment(None);
    Ok(url)
}

fn advertised_host(raw: &str) -> String {
    let raw = raw.trim();
    if raw.is_empty() || raw.len() > 253 {
        return "127.0.0.1".to_string();
    }
    if let Ok(address) = raw.parse::<Ipv4Addr>() {
        if address.is_unspecified()
            || address.is_broadcast()
            || address.is_multicast()
        {
            return "127.0.0.1".to_string();
        }
        return address.to_string();
    }
    let valid = raw.split('.').all(|label| {
        !label.is_empty()
            && label.len() <= 63
            && !label.starts_with('-')
            && !label.ends_with('-')
            && label
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
    });
    if valid {
        raw.to_string()
    } else {
        "127.0.0.1".to_string()
    }
}
