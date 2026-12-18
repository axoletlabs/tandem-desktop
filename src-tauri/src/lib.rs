mod credentials;
#[cfg(windows)]
mod addon_streams;
mod computer;
mod lan;
mod lan_media;
#[cfg(all(windows, target_env = "msvc"))]
mod mpv;
mod torrent;
mod torrent_stream;
mod timing;
mod telemetry;
mod updates;

use tauri::Manager;
use tauri_plugin_window_state::StateFlags;

#[cfg(not(all(windows, target_env = "msvc")))]
#[tauri::command]
fn mpv_available() -> bool {
    false
}

pub fn run() {
    timing::mark("process");
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_autostart::Builder::new().build())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(
            tauri_plugin_window_state::Builder::new()
                .with_state_flags(StateFlags::SIZE | StateFlags::POSITION | StateFlags::MAXIMIZED)
                .build(),
        )
        .manage(updates::Updates::default())
        .manage(computer::ComputerState::default())
        .manage(lan::LanSockets::default())
        .manage(lan_media::LanMedia::default())
        .manage(torrent::TorrentEngineState::default());
    #[cfg(all(windows, target_env = "msvc"))]
    let builder = builder.manage(mpv::MpvState::default());
    #[cfg(windows)]
    let builder = builder.manage(addon_streams::Lookups::default());
    let builder = builder.setup(|app| {
        timing::mark("webview-created");
        torrent::warm(app.handle().clone());
        #[cfg(all(windows, debug_assertions))]
        {
            use tauri_plugin_deep_link::DeepLinkExt;
            app.deep_link().register_all()?;
        }
        timing::mark("setup-complete");
        Ok(())
    });
    builder
        .invoke_handler(tauri::generate_handler![
            timing::timing_mark,
            #[cfg(windows)]
            addon_streams::stream_sources,
            #[cfg(windows)]
            addon_streams::cancel_stream_sources,
            telemetry::telemetry_device,
            telemetry::telemetry_send,
            updates::update_prepare,
            updates::update_discard,
            updates::update_install,
            credentials::stremio_credential_read,
            credentials::stremio_credential_save,
            credentials::stremio_credential_clear,
            computer::computer_start,
            computer::computer_stop,
            computer::computer_info,
            computer::computer_new_code,
            computer::computer_forget_phones,
            computer::computer_room_share,
            computer::computer_room_unshare,
            lan::room_socket_listen,
            lan::room_socket_stop_listener,
            lan::room_socket_connect,
            lan::room_socket_send,
            lan::room_socket_close,
            lan_media::lan_media_open,
            lan_media::lan_media_close,
            torrent::torrent_start,
            torrent::torrent_cancel,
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
            mpv::mpv_add_subtitle,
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
            mpv::mpv_redraw,
            #[cfg(all(windows, target_env = "msvc"))]
            mpv::mpv_state,
            #[cfg(all(windows, target_env = "msvc"))]
            mpv::mpv_close,
        ])
        .build(tauri::generate_context!())
        .expect("error while building Tandem")
        .run(|app, event| {
            if matches!(event, tauri::RunEvent::Exit) {
                tauri::async_runtime::block_on(async {
                    computer::shutdown(&app.state::<computer::ComputerState>()).await;
                    torrent::shutdown(&app.state::<torrent::TorrentEngineState>()).await;
                });
            }
        });
}
