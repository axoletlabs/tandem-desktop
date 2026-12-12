// Tauri sets dev for development servers. Packaged debug installers should
// open just the app window, without starting a separate console host.
#![cfg_attr(all(windows, not(dev)), windows_subsystem = "windows")]

fn main() {
    tandem_desktop_lib::run()
}
