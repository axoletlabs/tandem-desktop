mod credentials;
mod lan;
#[cfg(all(windows, target_env = "msvc"))]
mod mpv;
mod torrent;

#[cfg(not(all(windows, target_env = "msvc")))]
#[tauri::command]
fn mpv_available() -> bool {
    false
}

pub fn run() {
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_opener::init())
        .manage(lan::LanSockets::default())
        .manage(torrent::TorrentEngineState::default());
    #[cfg(all(windows, target_env = "msvc"))]
    let builder = builder.manage(mpv::MpvState::default());
    builder
        .invoke_handler(tauri::generate_handler![
            credentials::stremio_credential_read,
            credentials::stremio_credential_save,
            credentials::stremio_credential_clear,
            lan::room_socket_listen,
            lan::room_socket_stop_listener,
            lan::room_socket_connect,
            lan::room_socket_send,
            lan::room_socket_close,
            torrent::torrent_start,
            torrent::torrent_status,
            torrent::torrent_stop,
            #[cfg(not(all(windows, target_env = "msvc")))]
            mpv_available,
            #[cfg(all(windows, target_env = "msvc"))]
            mpv::mpv_available,
            #[cfg(all(windows, target_env = "msvc"))]
            mpv::mpv_init,
            #[cfg(all(windows, target_env = "msvc"))]
            mpv::mpv_load,
            #[cfg(all(windows, target_env = "msvc"))]
            mpv::mpv_play,
            #[cfg(all(windows, target_env = "msvc"))]
            mpv::mpv_pause,
            #[cfg(all(windows, target_env = "msvc"))]
            mpv::mpv_seek,
            #[cfg(all(windows, target_env = "msvc"))]
            mpv::mpv_set_rate,
            #[cfg(all(windows, target_env = "msvc"))]
            mpv::mpv_set_volume,
            #[cfg(all(windows, target_env = "msvc"))]
            mpv::mpv_set_muted,
            #[cfg(all(windows, target_env = "msvc"))]
            mpv::mpv_select_track,
            #[cfg(all(windows, target_env = "msvc"))]
            mpv::mpv_set_subtitle_style,
            #[cfg(all(windows, target_env = "msvc"))]
            mpv::mpv_state,
            #[cfg(all(windows, target_env = "msvc"))]
            mpv::mpv_close,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Tandem");
}
