const UNAVAILABLE: &str = "Tandem could not access Windows Credential Manager.";

#[cfg(windows)]
fn entry() -> Result<keyring::Entry, String> {
    let service = if cfg!(debug_assertions) {
        "com.axolet.tandem.desktop.debug"
    } else {
        "com.axolet.tandem.desktop"
    };
    keyring::Entry::new(service, "Stremio").map_err(|_| UNAVAILABLE.into())
}

#[tauri::command]
pub fn stremio_credential_read() -> Result<Option<String>, String> {
    #[cfg(windows)]
    match entry()?.get_password() {
        Ok(key) => Ok(Some(key)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(_) => Err(UNAVAILABLE.into()),
    }
    #[cfg(not(windows))]
    Err(UNAVAILABLE.into())
}

#[tauri::command]
pub fn stremio_credential_save(auth_key: String) -> Result<(), String> {
    #[cfg(windows)]
    {
        if auth_key.trim().is_empty() {
            return Err("Stremio did not send a sign-in key.".into());
        }
        entry()?.set_password(&auth_key).map_err(|_| UNAVAILABLE.into())
    }
    #[cfg(not(windows))]
    {
        let _ = auth_key;
        Err(UNAVAILABLE.into())
    }
}

#[tauri::command]
pub fn stremio_credential_clear() -> Result<(), String> {
    #[cfg(windows)]
    match entry()?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(_) => Err(UNAVAILABLE.into()),
    }
    #[cfg(not(windows))]
    Err(UNAVAILABLE.into())
}
