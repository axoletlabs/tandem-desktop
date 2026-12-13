//! Windows can spend ~21 s on a single unreachable IPv4 address. Stagger
//! connections for the built-in stream provider, including same-family answers.
//! Only the winner sends a GET. Keep the 25 s budget from AddonRepository.kt.
use std::{
    collections::{HashMap, HashSet},
    future::Future,
    io,
    net::SocketAddr,
    sync::Mutex,
    time::Duration,
};

use axum::body::{Body, to_bytes};
use hyper::{Request, Uri, client::conn::http1};
use hyper_util::{client::proxy::matcher::Matcher, rt::TokioIo};
use serde::Serialize;
use tokio::{net::{TcpStream, lookup_host}, sync::oneshot, task::JoinSet, time};
use tokio_native_tls::{TlsConnector, native_tls};

const HOST: &str = "torrentio.strem.fun";
const STAGGER: Duration = Duration::from_millis(250);
const TIMEOUT: Duration = Duration::from_secs(25);

#[derive(Default)]
pub struct Lookups(Mutex<HashMap<String, oneshot::Sender<()>>>);

#[derive(Serialize)]
pub struct StreamList {
    status: u16,
    body: String,
}

fn endpoint(path: &str) -> Option<Uri> {
    let tail = path.strip_prefix("/stream/")?.strip_suffix(".json")?;
    let (kind, id) = tail.split_once('/')?;
    if !matches!(kind, "movie" | "series" | "anime") || id.is_empty()
        || !id.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b':' | b'-' | b'_'))
    {
        return None;
    }
    format!("https://{HOST}{path}").parse().ok()
}

// Start the next dial immediately on failure. Dropping the set on success,
// cancellation or timeout aborts every outstanding dial.
async fn race<T, F>(
    addresses: Vec<SocketAddr>,
    connect: impl Fn(SocketAddr) -> F,
) -> io::Result<T>
where
    T: Send + 'static,
    F: Future<Output = io::Result<T>> + Send + 'static,
{
    let mut pending = JoinSet::new();
    let mut next = addresses.into_iter();
    let mut dial = next.next();
    loop {
        if let Some(addr) = dial.take() {
            pending.spawn(connect(addr));
        }
        if pending.is_empty() {
            return Err(io::Error::other("No reachable stream provider address"));
        }
        tokio::select! {
            biased;
            result = pending.join_next() => {
                if let Some(Ok(Ok(socket))) = result {
                    return Ok(socket);
                }
            }
            _ = time::sleep(STAGGER), if next.len() > 0 => {}
        }
        dial = next.next();
    }
}

async fn get(uri: Uri) -> Result<StreamList, Box<dyn std::error::Error + Send + Sync>> {
    crate::timing::mark("sources-dns");
    let mut seen = HashSet::new();
    let addresses = lookup_host((HOST, 443)).await?.filter(|a| seen.insert(*a)).collect();
    crate::timing::mark("sources-connect");
    let socket = race(addresses, TcpStream::connect).await?;
    crate::timing::mark("sources-tcp-ready");
    let tls = TlsConnector::from(native_tls::TlsConnector::new()?);
    let secure = tls.connect(HOST, socket).await?;
    let (mut client, connection) = http1::handshake(TokioIo::new(secure)).await?;
    let request = Request::get(uri.path())
        .header("Host", HOST)
        .header("Accept", "application/json")
        .header("User-Agent", "Tandem/0.1 (Desktop)")
        .body(Body::empty())?;
    // Drive HTTP in this task so aborting the lookup also drops its socket.
    let response = async move {
        let response = client.send_request(request).await?;
        crate::timing::mark("sources-headers");
        let status = response.status().as_u16();
        let data = to_bytes(Body::new(response.into_body()), 8 * 1024 * 1024).await?;
        crate::timing::mark("sources-body");
        Ok(StreamList { status, body: String::from_utf8(data.to_vec())? })
    };
    tokio::pin!(response);
    tokio::select! {
        result = &mut response => result,
        result = connection => {
            result?;
            response.await
        }
    }
}

#[tauri::command]
pub async fn stream_sources(
    state: tauri::State<'_, Lookups>,
    key: String,
    path: String,
) -> Result<Option<StreamList>, ()> {
    let uri = endpoint(&path).ok_or(())?;
    // Keep requests that require a system proxy on the normal HTTP plugin.
    if Matcher::from_system().intercept(&uri).is_some() {
        return Ok(None);
    }
    let (cancel, stopped) = oneshot::channel();
    state.0.lock().map_err(|_| ())?.insert(key.clone(), cancel);
    let result = tokio::select! {
        _ = stopped => return Err(()),
        result = time::timeout(TIMEOUT, get(uri)) => result,
    };
    state.0.lock().map_err(|_| ())?.remove(&key);
    result.map_err(|_| ())?.map(Some).map_err(|_| ())
}

#[tauri::command]
pub fn cancel_stream_sources(state: tauri::State<'_, Lookups>, key: String) -> Result<(), ()> {
    if let Some(cancel) = state.0.lock().map_err(|_| ())?.remove(&key) {
        let _ = cancel.send(());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::Ipv4Addr;

    fn pair() -> Vec<SocketAddr> {
        vec![(Ipv4Addr::LOCALHOST, 1).into(), (Ipv4Addr::LOCALHOST, 2).into()]
    }

    #[test]
    fn only_stream_paths_on_the_fixed_origin() {
        assert_eq!(endpoint("/stream/series/tt123:2:4.json").unwrap().host(), Some(HOST));
        for path in ["//other.invalid", "/stream/movie/../x.json", "/stream/movie/a?b.json",
                     "/stream/movie/a%2fx.json", "/stream/movie/.json"] {
            assert!(endpoint(path).is_none());
        }
    }

    #[tokio::test]
    async fn a_stalled_address_does_not_block_the_next_ipv4_address() {
        let dial = race(pair(), |address| async move {
            if address.port() == 1 { std::future::pending::<()>().await; }
            Ok(address.port())
        });
        let start = time::Instant::now();
        assert_eq!(time::timeout(Duration::from_secs(2), dial).await.unwrap().unwrap(), 2);
        assert!(start.elapsed() >= STAGGER);
    }

    #[tokio::test]
    async fn dropping_the_lookup_cancels_pending_connections() {
        let (started, ready) = oneshot::channel();
        let (guard, dropped) = oneshot::channel::<()>();
        let task = tokio::spawn(async move {
            let signals = Mutex::new(Some((started, guard)));
            race(vec![pair()[0]], |addr| {
                let (started, guard) = signals.lock().unwrap().take().unwrap();
                async move {
                    let _guard = guard;
                    started.send(()).unwrap();
                    std::future::pending::<()>().await;
                    Ok(addr)
                }
            }).await
        });
        ready.await.unwrap();
        task.abort();
        assert!(task.await.unwrap_err().is_cancelled());
        assert!(time::timeout(Duration::from_secs(2), dropped).await.unwrap().is_err());
    }

    #[tokio::test]
    async fn a_fast_winner_never_starts_another_connection() {
        let port = race(pair(), |address| {
            assert_eq!(address.port(), 1);
            async move { Ok(address.port()) }
        }).await.unwrap();
        assert_eq!(port, 1);
        assert!(race(pair(), |_| async { Err::<(), _>(io::Error::other("offline")) }).await.is_err());
    }
}
