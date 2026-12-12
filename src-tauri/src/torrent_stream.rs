//! Loopback playback endpoint. Follow Android engine/HttpRange.kt and record
//! reads where verified bytes leave librqbit, before they enter the HTTP body.
use std::{
    io::SeekFrom,
    net::Ipv4Addr,
    sync::{Arc, atomic::{AtomicU64, Ordering}},
    time::{Duration, Instant},
};

use axum::{
    Router,
    body::{Body, Bytes},
    extract::{Path, State},
    http::{HeaderMap, Method, StatusCode, header},
    response::{IntoResponse, Response},
    routing::get,
};
use librqbit::{Api, Session, api::TorrentIdOrHash};
use tokio::{io::{AsyncReadExt, AsyncSeekExt}, net::TcpListener};

use crate::timing;

pub async fn listen(session: Arc<Session>) -> Result<String, String> {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await
        .map_err(|_| "The torrent engine could not open its local stream port.".to_string())?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let router = Router::new()
        .route("/torrents/{id}/stream/{file}", get(stream))
        .with_state(session);
    tauri::async_runtime::spawn(async move {
        let _ = axum::serve(listener, router).await;
    });
    Ok(format!("http://127.0.0.1:{port}/torrents"))
}

// Half-open bounds. Accept a single open, bounded or suffix range.
fn bounds(range: &str, size: u64) -> Option<(u64, u64)> {
    let (unit, spec) = range.trim().split_once('=')?;
    if !unit.eq_ignore_ascii_case("bytes") || size == 0 { return None; }
    let (start, end) = spec.trim().split_once('-')?;
    if start.is_empty() {
        let suffix = end.trim().parse::<u64>().ok()?;
        return (suffix > 0).then(|| (size.saturating_sub(suffix), size));
    }
    let start = start.trim().parse::<u64>().ok()?;
    let end = if end.is_empty() { size } else {
        end.trim().parse::<u64>().ok()?.saturating_add(1).min(size)
    };
    (start < end).then_some((start, end))
}

// Dropping the body mid-read is common when a demuxer seeks elsewhere.
struct ReadTrace {
    request: u64,
    next: u64,
    started: Instant,
}

impl Drop for ReadTrace {
    fn drop(&mut self) {
        timing::mark(&format!("range-end r={} next={} elapsed_ms={}",
            self.request, self.next, self.started.elapsed().as_millis()));
    }
}

async fn stream(
    State(session): State<Arc<Session>>,
    Path((id, file)): Path<(usize, usize)>,
    method: Method,
    headers: HeaderMap,
) -> Response {
    let started = Instant::now();
    let torrent = TorrentIdOrHash::Id(id);
    let Some(handle) = session.get(torrent) else { return StatusCode::NOT_FOUND.into_response() };
    if !handle.only_files().is_some_and(|files| files.contains(&file)) {
        return StatusCode::NOT_FOUND.into_response();
    }
    let api = Api::new(session, None, None);
    let Ok(mut reader) = api.api_stream(torrent, file).await else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let size = reader.len();
    let mut response = Response::new(Body::empty());
    let (start, end) = if let Some(value) = headers.get(header::RANGE) {
        let Some((start, end)) = value.to_str().ok().and_then(|v| bounds(v, size)) else {
            *response.status_mut() = StatusCode::RANGE_NOT_SATISFIABLE;
            response.headers_mut().insert(header::CONTENT_RANGE, format!("bytes */{size}").parse().unwrap());
            return response;
        };
        *response.status_mut() = StatusCode::PARTIAL_CONTENT;
        response.headers_mut().insert(header::CONTENT_RANGE,
            format!("bytes {start}-{}/{size}", end - 1).parse().unwrap());
        (start, end)
    } else { (0, size) };
    let length = end - start;
    let out = response.headers_mut();
    out.insert(header::ACCEPT_RANGES, "bytes".parse().unwrap());
    out.insert(header::CONTENT_LENGTH, length.into());
    if let Ok(mime) = api.torrent_file_mime_type(torrent, file) {
        if let Ok(value) = mime.parse() { out.insert(header::CONTENT_TYPE, value); }
    }

    static NEXT: AtomicU64 = AtomicU64::new(1);
    let request = NEXT.fetch_add(1, Ordering::Relaxed);
    let trace = timing::enabled();
    if trace {
        timing::mark(&format!("range r={request} t={id} method={method} start={start} end={end} size={size}"));
    }
    if method == Method::HEAD { return response; }
    if start != 0 && reader.seek(SeekFrom::Start(start)).await.is_err() {
        return StatusCode::INTERNAL_SERVER_ERROR.into_response();
    }

    let mut progress = trace.then_some(ReadTrace { request, next: start, started });
    *response.body_mut() = Body::from_stream(async_stream::stream! {
        let mut reader = reader.take(length);
        let mut position = start;
        while position < end {
            let since = Instant::now();
            let mut chunk = Vec::with_capacity(65_536);
            match reader.read_buf(&mut chunk).await {
                Ok(0) => break,
                Ok(n) => {
                    if trace && (position == start || since.elapsed().as_millis() >= 100) {
                        let event = if position == start { "first-byte" } else { "read-resumed" };
                        timing::mark(&format!("{event} r={request} byte={position} wait_ms={} elapsed_ms={}",
                            since.elapsed().as_millis(), started.elapsed().as_millis()));
                    }
                    position += n as u64;
                    if let Some(record) = &mut progress { record.next = position; }
                    yield Ok::<Bytes, std::io::Error>(Bytes::from(chunk));
                }
                Err(error) => { yield Err(error); break; }
            }
        }
    });
    response
}

pub fn trace_pieces(session: Arc<Session>, id: usize, file: usize, candidate: u8) {
    if !timing::enabled() { return; }
    let key = TorrentIdOrHash::Id(id);
    let Some(handle) = session.get(key) else { return };
    // Independent clock so a long piece scan cannot shift sample boundaries.
    let samples = session.clone();
    tauri::async_runtime::spawn(async move {
        let mut ticks = tokio::time::interval(Duration::from_secs(1));
        ticks.tick().await;
        let mut previous = 0;
        for second in 1..=60 {
            ticks.tick().await;
            let Some(torrent) = samples.get(key) else { break };
            let Some(live) = torrent.live() else { break };
            let snapshot = live.stats_snapshot();
            let peers = snapshot.peer_stats;
            let total = snapshot.fetched_bytes;
            let received = total.saturating_sub(previous);
            previous = total;
            timing::mark(&format!(
                "swarm t={id} second={second} bytes={received} total={total} connected={} seeds={} seen={} connecting={} dead={} steals={} utp={} {}",
                peers.live, peers.live_seeders, peers.seen, peers.connecting, peers.dead,
                peers.steals, peers.live_utp, live.stream_diagnostics()
            ));
        }
    });
    let _ = handle.with_metadata(|meta| {
        let entry = &meta.file_infos[file];
        timing::mark(&format!("file t={id} candidate={candidate} offset={} size={} piece_size={} first={} last={}",
            entry.offset_in_torrent, entry.len, meta.lengths().default_piece_length(),
            entry.piece_range.start, entry.piece_range.end.saturating_sub(1)));
    });
    tauri::async_runtime::spawn(async move {
        let api = Api::new(session, None, None);
        let mut seen = std::collections::HashSet::new();
        while let Ok((bits, count)) = api.api_dump_haves(key) {
            let arrived = bits.iter_ones().take_while(|i| *i < count as usize)
                .filter(|i| seen.insert(*i)).map(|i| i.to_string()).collect::<Vec<_>>();
            if !arrived.is_empty() {
                timing::mark(&format!("verified t={id} pieces={}", arrived.join(",")));
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::bounds;

    #[test]
    fn only_single_byte_ranges_are_accepted() {
        assert_eq!(bounds("bytes=0-", 12), Some((0, 12)));
        assert_eq!(bounds("bytes=3-5", 12), Some((3, 6)));
        assert_eq!(bounds("bytes=3-20", 12), Some((3, 12)));
        assert_eq!(bounds("bytes=-4", 12), Some((8, 12)));
        for spec in ["bytes=12-", "bytes=-0", "bytes=4-1", "bytes=0-1,4-5"] {
            assert_eq!(bounds(spec, 12), None);
        }
    }
}
