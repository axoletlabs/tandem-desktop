//! Browser-only file selection. Inspect bounded ranges from the torrent's loopback endpoint.
//! A slow peer or unfamiliar container leaves the original pick in place.
use std::{future::Future, time::Duration};

use futures_util::{StreamExt, stream::FuturesUnordered};
use reqwest::{Client, StatusCode, header};
use serde::Serialize;

use super::{base_name, is_video, looks_like_sample, pick_file, torrent::TorrentFileResponse as File};

const HEAD: usize = 256 * 1024;
const SIBLING_BUDGET: Duration = Duration::from_secs(10);

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct BrowserInfo {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub index_at_end: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub browser_playable: Option<bool>,
    // The local media route supplies this to both the LAN viewer and the relay's HEAD.
    #[serde(skip)]
    pub mime: Option<&'static str>,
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

/// A room supplies its host's actual index. A phone may only have a filename.
/// In a pack, neither a substring nor the largest file identifies the intended video.
pub(super) fn pick(files: &[File], index: Option<usize>, name: Option<&str>) -> Result<usize, &'static str> {
    let picked = pick_file(files, index, name).ok_or("This torrent has no playable file.")?;
    if index == Some(picked) {
        return Ok(picked);
    }
    let videos = files.iter().filter(|f| {
        f.length > 0 && !f.is_pad && is_video(&f.name) && !looks_like_sample(&f.name)
    });
    if videos.clone().nth(1).is_none() {
        return Ok(picked);
    }
    if let Some(name) = name.map(str::trim).filter(|s| !s.is_empty()) {
        let name = name.replace('\\', "/");
        let mut matches = files.iter().filter(|f| {
            f.length > 0 && !f.is_pad && (f.path.eq_ignore_ascii_case(&name) || f.name.eq_ignore_ascii_case(&name))
        });
        if let (Some(file), None) = (matches.next(), matches.next()) {
            return Ok(file.index);
        }
    } else if index.is_none() {
        // A pack containing only alternate encodings still has just one title.
        if let Some(key) = files.iter().find(|f| f.index == picked).and_then(encoding_key) {
            if videos.into_iter().all(|f| encoding_key(f) == Some(key)) {
                return Ok(picked);
            }
        }
    }
    Err("This torrent has several videos and the source didn't identify one. Try another source.")
}

/// Keep the entire folder and title, including any part, episode, year or edition.
/// Only remove a trailing sequence of known resolution and codec tags. An unmarked
/// title alone cannot distinguish remakes or episodes with generic filenames.
fn encoding_key(file: &File) -> Option<&str> {
    if looks_like_sample(&file.path) || !matches!(extension(file).as_str(), "mp4" | "mov" | "m4v") {
        return None;
    }
    let (mut stem, _) = file.path.rsplit_once('.')?;
    let separators = ['.', ' ', '_', '-'];
    while let Some((rest, tag)) = stem.rsplit_once(separators) {
        match tag.to_ascii_lowercase().as_str() {
            "480p" | "576p" | "720p" | "1080p" | "1440p" | "2160p" | "4320p" | "4k" | "8k"
            | "x264" | "x265" | "h264" | "h265" | "avc" | "hevc" | "av1" | "aac" => stem = rest,
            _ => break,
        }
    }
    let name = base_name(stem);
    let (title, marker) = name.rsplit_once(separators)?;
    if !title.chars().any(char::is_alphanumeric) {
        return None;
    }
    let marker = marker.strip_prefix('(').and_then(|m| m.strip_suffix(')')).unwrap_or(marker);
    let year = marker.len() == 4 && matches!(marker.parse::<u16>(), Ok(1888..=2099));
    let lower = marker.to_ascii_lowercase();
    let digits = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
    let episode = lower.strip_prefix('s').and_then(|s| s.split_once('e'))
        .or_else(|| lower.split_once('x'))
        .is_some_and(|(season, number)| {
            season.len() <= 2 && number.len() <= 3 && digits(season) && digits(number)
        });
    (year || episode).then_some(stem)
}

const EBML: u32 = 0x1a45dfa3;
const SEGMENT: u32 = 0x18538067;
const CUES: u32 = 0x1c53bb6b;

/// EBML IDs retain their width bit. Sizes drop it, with all value bits set meaning
/// unknown length. Never allocate from the declared size or walk beyond the probe.
fn element<'a>(input: &mut &'a [u8]) -> Option<(u32, &'a [u8])> {
    let bytes = *input;
    let id_len = bytes.first()?.leading_zeros() as usize + 1;
    if id_len > 4 { return None; }
    let id = bytes.get(..id_len)?.iter().fold(0u32, |n, &b| (n << 8) | u32::from(b));
    let size_len = bytes.get(id_len)?.leading_zeros() as usize + 1;
    if size_len > 8 { return None; }
    let size_bytes = bytes.get(id_len..id_len + size_len)?;
    let mask = (1u64 << (7 * size_len)) - 1;
    let size = size_bytes.iter().fold(0u64, |n, &b| (n << 8) | u64::from(b)) & mask;
    let payload = &bytes[id_len + size_len..];
    let length = if size == mask {
        // Only Segment and Cluster may have unknown sizes in Matroska.
        if !matches!(id, SEGMENT | 0x1f43b675) { return None; }
        payload.len()
    } else {
        if size > payload.len() as u64 && matches!(id, EBML | 0x4282) { return None; }
        size.min(payload.len() as u64) as usize
    };
    let (data, rest) = payload.split_at(length);
    *input = rest;
    Some((id, data))
}

fn ebml_info(mut head: &[u8], complete_probe: bool) -> Option<BrowserInfo> {
    let (EBML, mut header) = element(&mut head)? else { return None };
    let mut mime = None;
    while !header.is_empty() {
        let (id, value) = element(&mut header)?;
        if id == 0x4282 {
            mime = Some(match value {
                b"matroska" => "video/x-matroska",
                b"webm" => "video/webm",
                _ => return None,
            });
        }
    }
    let mut info = BrowserInfo {
        mime: Some(mime?), browser_playable: Some(true), index_at_end: None,
    };
    while !head.is_empty() {
        let (id, mut segment) = element(&mut head)?;
        if id == 0xec { continue; } // Void
        if id != SEGMENT { return None; }
        // SeekHead contains the Cues ID as a reference even when the actual index
        // is at EOF. Only a direct child of Segment counts. Skip entire clusters.
        while !segment.is_empty() {
            let Some((id, _)) = element(&mut segment) else { return Some(info) };
            if id == CUES {
                info.index_at_end = Some(false);
                return Some(info);
            }
        }
        if complete_probe { info.index_at_end = Some(true); }
        break;
    }
    Some(info)
}

fn inspect(head: &[u8], len: u64) -> BrowserInfo {
    if head.starts_with(&EBML.to_be_bytes()) {
        return ebml_info(head, head.len() as u64 >= len.min(HEAD as u64)).unwrap_or_default();
    }
    if let Some(tail) = index_at_end(head, len) {
        return BrowserInfo {
            index_at_end: Some(tail), browser_playable: Some(true), mime: Some("video/mp4"),
        };
    }
    let transport = |start: usize, stride: usize| (0..3).all(|n| head.get(start + n * stride) == Some(&0x47));
    let blocked = (head.starts_with(b"RIFF") && head.get(8..12) == Some(b"AVI "))
        || head.starts_with(b"FLV")
        || head.starts_with(&[0x30, 0x26, 0xb2, 0x75, 0x8e, 0x66, 0xcf, 0x11,
                              0xa6, 0xd9, 0x00, 0xaa, 0x00, 0x62, 0xce, 0x6c])
        || transport(0, 188) || transport(4, 192);
    BrowserInfo { browser_playable: blocked.then_some(false), ..BrowserInfo::default() }
}

async fn probe(client: &Client, base: &str, file: &File) -> BrowserInfo {
    let limit = file.length.min(HEAD as u64) as usize;
    let mut head = Vec::with_capacity(limit);
    let _ = tokio::time::timeout(Duration::from_secs(10), async {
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
    inspect(&head, file.length)
}

/// Temporarily add at most three encodings of the same title. Independent requests let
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
    let Some(key) = encoding_key(original) else {
        return Ok((picked, info));
    };
    let mut candidates: Vec<_> = files.iter().filter(|f| {
        f.index != picked && f.length > 0 && !f.is_pad && encoding_key(f) == Some(key)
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

    fn video(index: usize, path: &str) -> File {
        File {
            index, name: base_name(path).to_owned(), path: path.to_owned(),
            length: 1_000_000 - index as u64, is_pad: false,
        }
    }

    #[test]
    fn packs_require_an_index_or_a_unique_file_name() {
        let files = [
            video(0, "One/Show.S01E02.mp4"),
            video(1, "One/Show.S01E01.mp4"),
            video(2, "Two/Show.S01E02.mp4"),
        ];
        assert_eq!(pick(&files, Some(1), None), Ok(1));
        assert_eq!(pick(&files, None, Some("Show.S01E01.mp4")), Ok(1));
        assert_eq!(pick(&files, None, Some("Two\\Show.S01E02.mp4")), Ok(2));
        assert!(pick(&files, None, Some("Show.S01E02.mp4")).is_err());
        assert!(pick(&files, None, Some("Show.S01E0")).is_err());
        assert!(pick(&files, Some(77), None).is_err());
        assert!(pick(&files, None, None).is_err());
        assert_eq!(pick(&files[..1], None, None), Ok(0));
        let encodings = [video(0, "Movie.2024.1080p.mp4"), video(1, "Movie.2024.720p.mp4")];
        assert_eq!(pick(&encodings, None, None), Ok(0));
    }

    #[test]
    fn encoding_changes_must_preserve_the_title_year_episode_and_folder() {
        for (original, alternate) in [
            ("Series.S01E02.1080p.x264.mp4", "Series.S01E02.720p.HEVC.m4v"),
            ("Season 2/Show 2x04.mp4", "Season 2/Show 2x04 1080p.mov"),
            ("Movie (2024) 2160p.mp4", "Movie (2024) 720p.mp4"),
        ] {
            let file = video(0, original);
            let key = encoding_key(&file).unwrap();
            assert_eq!(encoding_key(&video(1, alternate)), Some(key));
        }
        for (original, other) in [
            ("Show.S01E02.mp4", "Show.S01E03.720p.mp4"),
            ("Show.S01E02.mp4", "Show.S02E02.mp4"),
            ("Show.S01E02.mp4", "Other.S01E02.mp4"),
            ("Show.S01E02.mp4", "Show.S01E02E03.mp4"),
            ("Movie.2024.mp4", "Other.2024.mp4"),
            ("Movie.2024.mp4", "Movie.1990.mp4"),
            ("Movie.2024.mp4", "Movie.2.2024.mp4"),
            ("Movie.2024.mp4", "Movie.2024.Part2.mp4"),
            ("Movie.2024.mp4", "Movie.2024.Extended.mp4"),
            ("Movie.2024.mp4", "Movie.2024.sample.mp4"),
            ("One/Movie.2024.mp4", "Two/Movie.2024.mp4"),
        ] {
            let file = video(0, original);
            let key = encoding_key(&file).unwrap();
            assert_ne!(encoding_key(&video(1, other)), Some(key), "{other}");
        }
        for ambiguous in ["Movie.1080p.mp4", "Movie.1920x1080.mp4", "1.mp4", "S01E02.mp4", "Pack/2024.mp4", "Show.S01.mp4"] {
            assert!(encoding_key(&video(0, ambiguous)).is_none(), "{ambiguous}");
        }
    }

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

    fn matroska_head(cues: bool) -> Vec<u8> {
        // The SeekHead points at Cues in both files. The first cluster spans
        // the end of our probe and can also contain the four ID bytes.
        let mut bytes = b"\x1a\x45\xdf\xa3\x8b\x42\x82\x88matroska".to_vec();
        bytes.extend_from_slice(b"\x18\x53\x80\x67\x01\x00\x00\x00\x00\x0f\x00\x00");
        bytes.extend_from_slice(b"\x11\x4d\x9b\x74\x87\x53\xab\x84\x1c\x53\xbb\x6b");
        if cues {
            bytes.extend_from_slice(b"\x1c\x53\xbb\x6b\x40\x02\xbb\x80");
        }
        bytes.extend_from_slice(b"\x1f\x43\xb6\x75\x28\x00\x00\x1c\x53\xbb\x6b");
        bytes.resize(HEAD, 0);
        bytes
    }

    #[test]
    fn matroska_looks_for_cues_in_the_segment_and_ignores_seek_references() {
        for cues in [true, false] {
            let info = inspect(&matroska_head(cues), 1_000_000);
            assert_eq!(info.browser_playable, Some(true));
            assert_eq!(info.index_at_end, Some(!cues));
            assert_eq!(info.mime, Some("video/x-matroska"));
        }
        let partial = matroska_head(false);
        assert_eq!(inspect(&partial[..64], 1_000_000).index_at_end, None);
    }

    #[test]
    fn webm_has_its_own_type_and_accepts_an_unknown_segment_size() {
        let head = b"\x1a\x45\xdf\xa3\x87\x42\x82\x84webm\x18\x53\x80\x67\xff\x1c\x53\xbb\x6b\x80";
        let info = inspect(head, head.len() as u64);
        assert_eq!(info.mime, Some("video/webm"));
        assert_eq!(info.browser_playable, Some(true));
        assert_eq!(info.index_at_end, Some(false));
    }

    #[test]
    fn unknown_or_incomplete_bytes_never_refuse_playback() {
        for bytes in [&b""[..], b"RIFF1234WAVE", b"FL", b"\x1a\x45\xdf\xa3\x00",
                      b"\x1a\x45\xdf\xa3\x8b\x42\x82\x88matr", b"\x1a\x45\xdf\xa3\x87\x42\x82\x84test"] {
            assert_eq!(inspect(bytes, 500), BrowserInfo::default());
        }
    }

    #[test]
    fn only_confirmed_avi_asf_flv_and_transport_streams_are_refused() {
        let asf = b"\x30\x26\xb2\x75\x8e\x66\xcf\x11\xa6\xd9\x00\xaa\x00\x62\xce\x6c";
        for bytes in [&b"RIFF1234AVI "[..], b"FLV", asf] {
            assert_eq!(inspect(bytes, 500).browser_playable, Some(false));
        }
        for (start, stride) in [(0, 188), (4, 192)] {
            let mut ts = [0; 400];
            ts[start] = 0x47;
            ts[start + stride] = 0x47;
            assert_eq!(inspect(&ts, 500), BrowserInfo::default());
            ts[start + 2 * stride] = 0x47;
            assert_eq!(inspect(&ts, 500).browser_playable, Some(false));
        }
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
                    7 => matroska_head(false),
                    8 => b"RIFF1234AVI ".to_vec(),
                    _ => vec![0; 5],
                };
                body.resize(HEAD, 0);
                (StatusCode::PARTIAL_CONTENT, body)
            }));
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let base = format!("http://{}", listener.local_addr().unwrap());
            let task = tauri::async_runtime::spawn(async move { axum::serve(listener, router).await.unwrap() });
            // The same loopback route may be mislabeled in either direction.
            let client = Client::builder().no_proxy().build().unwrap();
            let mkv = probe(&client, &base, &video(7, "Film.avi")).await;
            assert_eq!((mkv.mime, mkv.browser_playable, mkv.index_at_end), (Some("video/x-matroska"), Some(true), Some(true)));
            let mp4 = probe(&client, &base, &video(1, "Film.wmv")).await;
            assert_eq!((mp4.mime, mp4.browser_playable), (Some("video/mp4"), Some(true)));
            assert_eq!(probe(&client, &base, &video(8, "Film.mkv")).await.browser_playable, Some(false));
            assert_eq!(probe(&client, &base, &video(9, "Film.avi")).await, BrowserInfo::default());
            let mut files = [
                video(0, "Show.S01E01.2160p.mp4"),
                video(1, "Show.S01E02.1080p.mp4"),
                video(2, "Movie.2024.1080p.mp4"),
                video(3, "Show.S01E01.720p.mp4"),
                video(4, "Show.S01E01.480p.mp4"),
                video(5, "Show.S01E01.1080p.mp4"),
                video(6, "Show.S01E01.576p.mp4"),
            ];
            let selections = Mutex::new(Vec::new());
            let select = |indices| {
                selections.lock().unwrap().push(indices);
                std::future::ready(Ok(()))
            };
            let (idx, info) = choose(&base, &files, 0, select).await.unwrap();
            assert_eq!((idx, info.index_at_end), (5, Some(false)));
            assert_eq!(*selections.lock().unwrap(), vec![vec![0, 3, 4, 5], vec![5]]);
            // A larger fast-start episode is still available, but no matching encoding is.
            files[5] = video(5, "Show.S02E01.1080p.mp4");
            let (idx, info) = choose(&base, &files, 0, select).await.unwrap();
            assert_eq!((idx, info.index_at_end), (0, Some(true)));
            assert_eq!(selections.lock().unwrap().last().unwrap(), &vec![0]);
            // With only unrelated files, never even ask to activate a second file.
            selections.lock().unwrap().clear();
            let (idx, _) = choose(&base, &files[..3], 0, select).await.unwrap();
            assert_eq!(idx, 0);
            assert!(selections.lock().unwrap().is_empty());
            let status = info.fields(serde_json::json!({ "progress": 0.4 }));
            assert_eq!(status, serde_json::json!({ "indexAtEnd": true, "browserPlayable": true, "progress": 0.4 }));
            task.abort();
        });
    }
}
