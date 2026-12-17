//! Browser-only file selection. Inspect bounded ranges from the torrent's loopback endpoint.
//! A slow peer or unfamiliar container leaves the original pick in place.
use std::{future::Future, time::Duration};

use futures_util::{StreamExt, stream::FuturesUnordered};
use reqwest::{Client, StatusCode, header};
use serde::Serialize;

use super::{looks_like_sample, torrent::TorrentFileResponse as File};

const HEAD: usize = 256 * 1024;
const SIBLING_BUDGET: Duration = Duration::from_secs(10);

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct BrowserInfo {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub index_at_end: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub browser_playable: Option<bool>,
}

impl BrowserInfo {
    pub fn fields(self, mut value: serde_json::Value) -> serde_json::Value {
        if let Some(tail) = self.index_at_end {
            value["indexAtEnd"] = tail.into();
        }
        if let Some(playable) = self.browser_playable {
            value["browserPlayable"] = playable.into();
        }
        value
    }
}

/// Walk top-level boxes only. The payload of a large mdat normally extends past our head.
/// Its declared end must still fit in the file, with space for a following index.
fn index_at_end(head: &[u8], file_size: u64) -> Option<bool> {
    let mut at = 0usize;
    loop {
        let b = head.get(at..)?;
        let size = u32::from_be_bytes(b.get(..4)?.try_into().ok()?);
        let kind = b.get(4..8)?;
        let (size, header) = match size {
            0 => return None,
            1 => (u64::from_be_bytes(b.get(8..16)?.try_into().ok()?), 16),
            n => (u64::from(n), 8),
        };
        let end = (at as u64).checked_add(size)?;
        if size < header || end > file_size {
            return None;
        }
        match kind {
            b"moov" => return Some(false),
            b"mdat" => return (file_size - end >= 8).then_some(true),
            b"ftyp" | b"free" | b"wide" | b"skip" | b"uuid" | b"styp" | b"sidx" | b"pdin" => {}
            _ if at == 0 => return None,
            _ => {}
        }
        at = usize::try_from(end).ok()?;
    }
}

fn extension(file: &File) -> String {
    file.name.rsplit_once('.').map_or_else(String::new, |(_, ext)| ext.to_ascii_lowercase())
}

fn unsupported(ext: &str) -> bool {
    matches!(ext, "mkv" | "avi" | "wmv" | "ts" | "m2ts" | "mts" | "flv")
}

fn inspect(ext: &str, head: &[u8], len: u64) -> BrowserInfo {
    let ebml = head.starts_with(&[0x1a, 0x45, 0xdf, 0xa3]);
    // Matroska and WebM share EBML. Distinguish their DocType elements.
    let prefix = &head[..head.len().min(4096)];
    let doc = |name: &[u8]| prefix.windows(name.len()).any(|part| part == name);
    let transport = |start: usize, stride: usize| (0..3).all(|n| head.get(start + n * stride) == Some(&0x47));
    let blocked = (ebml && doc(b"\x42\x82\x88matroska"))
        || (head.starts_with(b"RIFF") && head.get(8..12) == Some(b"AVI "))
        || head.starts_with(b"FLV")
        || head.starts_with(&[0x30, 0x26, 0xb2, 0x75, 0x8e, 0x66, 0xcf, 0x11,
                              0xa6, 0xd9, 0x00, 0xaa, 0x00, 0x62, 0xce, 0x6c])
        || transport(0, 188) || transport(4, 192);
    let tail = index_at_end(head, len);
    let playable = if blocked {
        Some(false)
    } else if tail.is_some() || (ebml && doc(b"\x42\x82\x84webm")) {
        Some(true)
    } else {
        unsupported(ext).then_some(false)
    };
    BrowserInfo { index_at_end: tail, browser_playable: playable }
}

async fn probe(client: &Client, base: &str, file: &File) -> BrowserInfo {
    let ext = extension(file);
    let limit = file.length.min(HEAD as u64) as usize;
    let mut head = Vec::with_capacity(limit);
    // An unsupported extension needs only a short opportunity to check for a mislabeled file.
    let wait = if unsupported(&ext) { Duration::from_millis(500) } else { Duration::from_secs(10) };
    let _ = tokio::time::timeout(wait, async {
        let Ok(mut response) = client.get(format!("{base}/stream/{}", file.index))
            .header(header::RANGE, format!("bytes=0-{}", limit - 1)).send().await else { return };
        if response.status() != StatusCode::PARTIAL_CONTENT {
            return;
        }
        while head.len() < limit {
            let Ok(Some(bytes)) = response.chunk().await else { break };
            head.extend_from_slice(&bytes[..bytes.len().min(limit - head.len())]);
        }
    }).await;
    inspect(&ext, &head, file.length)
}

/// Temporarily add at most three files to this viewer's selection. Independent requests let
/// a responsive sibling win even when the largest one stalls. Close every probe before
/// narrowing the selection to the winning file.
pub(super) async fn choose<F, Fut>(
    base: &str, files: &[File], picked: usize, select: F,
) -> Result<(usize, BrowserInfo), String>
where
    F: Fn(Vec<usize>) -> Fut,
    Fut: Future<Output = Result<(), String>>,
{
    let original = files.iter().find(|f| f.index == picked && f.length > 0 && !f.is_pad)
        .ok_or_else(|| "This torrent has no playable file.".to_string())?;
    let client = Client::builder().no_proxy().redirect(reqwest::redirect::Policy::none())
        .build().map_err(|_| "The computer could not open that file.".to_string())?;
    let info = probe(&client, base, original).await;
    if info.index_at_end != Some(true) || info.browser_playable == Some(false) {
        return Ok((picked, info));
    }
    let mut candidates: Vec<_> = files.iter().filter(|f| {
        f.index != picked && f.length > 0 && !f.is_pad && !looks_like_sample(&f.path)
            && matches!(extension(f).as_str(), "mp4" | "mov" | "m4v")
    }).collect();
    candidates.sort_by_key(|f| std::cmp::Reverse(f.length));
    candidates.truncate(3);
    if candidates.is_empty() {
        return Ok((picked, info));
    }
    let mut winner = None;
    let _ = tokio::time::timeout(SIBLING_BUDGET, async {
        let mut selected = vec![picked];
        selected.extend(candidates.iter().map(|f| f.index));
        if select(selected).await.is_err() { return; }
        let mut probes = FuturesUnordered::new();
        let http = &client;
        for (rank, file) in candidates.iter().copied().enumerate() {
            probes.push(async move { (rank, file.index, probe(http, base, file).await) });
        }
        while let Some((rank, index, result)) = probes.next().await {
            if result.index_at_end == Some(false) && result.browser_playable == Some(true)
                && winner.as_ref().is_none_or(|(best, _, _)| rank < *best)
            {
                winner = Some((rank, index, result));
                if rank == 0 { break; }
            }
        }
    }).await;
    if let Some((_, index, result)) = winner {
        if select(vec![index]).await.is_ok() {
            return Ok((index, result));
        }
    }
    select(vec![picked]).await?;
    Ok((picked, info))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    fn boxes(kinds: &[&[u8; 4]]) -> Vec<u8> {
        let mut bytes = Vec::new();
        for kind in kinds {
            bytes.extend_from_slice(&8u32.to_be_bytes());
            bytes.extend_from_slice(*kind);
        }
        bytes
    }

    #[test]
    fn reads_box_order_and_extended_sizes_without_searching_payloads() {
        for (first, last, expected) in [(b"moov", b"mdat", false), (b"mdat", b"moov", true)] {
            for position in 0..=2 {
                let mut kinds = vec![first, last];
                kinds.insert(position, b"ftyp");
                assert_eq!(index_at_end(&boxes(&kinds), 24), Some(expected));
            }
        }
        let mut bytes = boxes(&[b"ftyp"]);
        bytes.extend_from_slice(&1u32.to_be_bytes());
        bytes.extend_from_slice(b"free");
        bytes.extend_from_slice(&20u64.to_be_bytes());
        bytes.extend_from_slice(b"moov");
        bytes.extend_from_slice(&boxes(&[b"mdat", b"moov"]));
        assert_eq!(index_at_end(&bytes, bytes.len() as u64), Some(true));
        let mut large = boxes(&[b"ftyp", b"mdat"]);
        large[8..12].copy_from_slice(&1_000_000u32.to_be_bytes());
        assert_eq!(index_at_end(&large, 1_000_080), Some(true));
    }

    #[test]
    fn incomplete_or_invalid_headers_are_inconclusive() {
        let mut bytes = boxes(&[b"ftyp", b"mdat", b"moov"]);
        for end in 0..16 {
            assert_eq!(index_at_end(&bytes[..end], 24), None);
        }
        for size in [0u32, 1, 4, 17, u32::MAX] {
            bytes[8..12].copy_from_slice(&size.to_be_bytes());
            assert_eq!(index_at_end(&bytes[..16], 24), None);
        }
        assert_eq!(index_at_end(b"not an MP4: moov", 100), None);
        assert_eq!(index_at_end(&boxes(&[b"ftyp", b"mdat"]), 16), None);
    }

    #[test]
    fn checks_container_signatures_and_does_not_confuse_webm_with_matroska() {
        for ext in ["mkv", "avi", "wmv", "ts", "m2ts", "mts", "flv"] {
            assert_eq!(inspect(ext, &[], 300).browser_playable, Some(false));
        }
        for bytes in [&b"\x1a\x45\xdf\xa3\x42\x82\x88matroska"[..], b"RIFF1234AVI ", b"FLV"] {
            assert_eq!(inspect("mp4", bytes, 500).browser_playable, Some(false));
        }
        let webm = b"\x1a\x45\xdf\xa3\x42\x82\x84webm";
        assert_eq!(inspect("mkv", webm, 500).browser_playable, Some(true));
        assert_eq!(inspect("mkv", &boxes(&[b"ftyp", b"moov", b"mdat"]), 24).browser_playable, Some(true));
        assert_eq!(inspect("mp4", &[], 300), BrowserInfo::default());
        let mut ts = [0; 400];
        for i in [4, 196, 388] { ts[i] = 0x47; }
        assert_eq!(inspect("mp4", &ts, 500).browser_playable, Some(false));
    }

    #[test]
    fn browser_start_probes_loopback_ranges_and_keeps_only_the_selected_file() {
        use axum::{Router, extract::Path, http::HeaderMap, routing::get};
        tauri::async_runtime::block_on(async {
            let router = Router::new().route("/stream/{idx}", get(|Path(idx): Path<usize>, headers: HeaderMap| async move {
                assert_eq!(headers[header::RANGE], "bytes=0-262143");
                let mut body = match idx {
                    0 => boxes(&[b"ftyp", b"mdat", b"moov"]),
                    1 | 5 => boxes(&[b"ftyp", b"moov", b"mdat"]),
                    _ => vec![0; 5],
                };
                body.resize(HEAD, 0);
                (StatusCode::PARTIAL_CONTENT, body)
            }));
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let base = format!("http://{}", listener.local_addr().unwrap());
            let task = tauri::async_runtime::spawn(async move { axum::serve(listener, router).await.unwrap() });
            let file = |index: usize| File {
                index, name: format!("{index}.MP4"), path: format!("{index}.MP4"),
                length: 1_000_000 - index as u64, is_pad: false,
            };
            let mut files: Vec<_> = (0..6).map(file).collect();
            let selections = Mutex::new(Vec::new());
            let select = |indices| {
                selections.lock().unwrap().push(indices);
                std::future::ready(Ok(()))
            };
            let (idx, info) = choose(&base, &files, 0, select).await.unwrap();
            assert_eq!((idx, info.index_at_end), (1, Some(false)));
            assert_eq!(*selections.lock().unwrap(), vec![vec![0, 1, 2, 3], vec![1]]);
            files[1].path = "sample.mp4".into();
            let (idx, info) = choose(&base, &files, 0, select).await.unwrap();
            assert_eq!((idx, info.index_at_end), (0, Some(true)));
            assert_eq!(selections.lock().unwrap().last().unwrap(), &vec![0]);
            let status = info.fields(serde_json::json!({ "progress": 0.4 }));
            assert_eq!(status, serde_json::json!({ "indexAtEnd": true, "browserPlayable": true, "progress": 0.4 }));
            task.abort();
        });
    }
}
