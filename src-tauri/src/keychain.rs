//! The Artificial Analysis API key, kept in the macOS Keychain.

const SERVICE: &str = "dev.tokpull.desktop";
const ACCOUNT: &str = "artificial-analysis-api-key";

fn entry() -> Result<keyring::Entry, String> {
    keyring::Entry::new(SERVICE, ACCOUNT).map_err(|e| e.to_string())
}

pub fn get() -> Result<Option<String>, String> {
    match entry()?.get_password() {
        Ok(key) => Ok(Some(key)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(error) => Err(error.to_string()),
    }
}

pub fn set(key: Option<&str>) -> Result<(), String> {
    let entry = entry()?;
    match key.map(str::trim).filter(|k| !k.is_empty()) {
        Some(key) => entry.set_password(key).map_err(|e| e.to_string()),
        None => match entry.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(error) => Err(error.to_string()),
        },
    }
}
