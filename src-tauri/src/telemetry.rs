//! Coarse desktop equivalents of Android Telemetry.deviceJson. Never read a
//! host name, account, display path, adapter ID or registry key.
use serde::Serialize;

#[derive(Serialize)]
pub struct DesktopDevice {
    os: String,
    abi: &'static str,
    gpu: Option<String>,
}

#[tauri::command]
pub async fn telemetry_device() -> DesktopDevice {
    let mut device = DesktopDevice {
        os: std::env::consts::OS.to_owned(),
        abi: std::env::consts::ARCH,
        gpu: None,
    };
    #[cfg(windows)]
    {
        use windows_sys::{
            Wdk::System::SystemServices::RtlGetVersion,
            Win32::{
                Graphics::Gdi::{DISPLAY_DEVICE_PRIMARY_DEVICE, DISPLAY_DEVICEW, EnumDisplayDevicesW},
                System::SystemInformation::OSVERSIONINFOW,
            },
        };
        let mut version = OSVERSIONINFOW {
            dwOSVersionInfoSize: std::mem::size_of::<OSVERSIONINFOW>() as u32,
            ..Default::default()
        };
        // SAFETY: the two output structures have their required sizes set.
        if unsafe { RtlGetVersion(&mut version) } == 0 {
            let major = if version.dwMajorVersion == 10 && version.dwBuildNumber >= 22000 {
                11
            } else {
                version.dwMajorVersion
            };
            device.os = format!("Windows {major}");
        }
        let mut display = DISPLAY_DEVICEW {
            cb: std::mem::size_of::<DISPLAY_DEVICEW>() as u32,
            ..Default::default()
        };
        for index in 0..16 {
            // A null input selects display adapters. Only copy the friendly model.
            if unsafe { EnumDisplayDevicesW(std::ptr::null(), index, &mut display, 0) } == 0 {
                break;
            }
            if display.StateFlags & DISPLAY_DEVICE_PRIMARY_DEVICE != 0 {
                let name = display.DeviceString.split(|c| *c == 0).next().unwrap_or_default();
                device.gpu = Some(String::from_utf16_lossy(name));
                break;
            }
        }
    }
    device
}

#[tauri::command]
pub async fn telemetry_send(batch: String) -> bool {
    if cfg!(debug_assertions) && std::env::var_os("TAURI_WEBVIEW_AUTOMATION").is_some() {
        return true;
    }
    // A dedicated, cookieless client. Never forward a batch to a redirect.
    let Ok(client) = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(std::time::Duration::from_secs(12))
        .build() else { return false };
    let delivered = client.post("https://tandem.axolet.com/telemetry/events")
        .header("Content-Type", "application/json; charset=utf-8")
        .header("User-Agent", concat!("Tandem/", env!("CARGO_PKG_VERSION"), " (Desktop)"))
        .body(batch)
        .send().await.is_ok_and(|response| response.status().is_success());
    crate::timing::mark(if delivered { "telemetry-delivered" } else { "telemetry-held" });
    delivered
}
