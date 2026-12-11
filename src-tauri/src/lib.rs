mod lan;

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_http::init())
        .manage(lan::LanSockets::default())
        .invoke_handler(tauri::generate_handler![
            lan::room_socket_listen,
            lan::room_socket_stop_listener,
            lan::room_socket_connect,
            lan::room_socket_send,
            lan::room_socket_close,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Tandem");
}
