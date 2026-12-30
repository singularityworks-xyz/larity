use keyring::{Entry, Error};
use tauri::Manager;

#[derive(serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Operation {
    Read,
    Write,
    Clear,
}

#[tauri::command]
pub async fn session_credential(
    window: tauri::WebviewWindow,
    operation: Operation,
    token: Option<String>,
    origin: String,
) -> Result<Option<String>, String> {
    if window.label() != crate::audio::MAIN_WINDOW_LABEL || origin.len() > 255 {
        return Err("Invalid credential request".into());
    }
    let service = format!("{}.session", window.app_handle().config().identifier);
    tauri::async_runtime::spawn_blocking(move || {
        let entry = Entry::new(&service, &origin)?;
        let result = match operation {
            Operation::Read => entry.get_password().map(Some),
            Operation::Write => entry
                .set_password(&token.ok_or(Error::NoEntry)?)
                .map(|_| None),
            Operation::Clear => entry.delete_credential().map(|_| None),
        };
        match result {
            Err(Error::NoEntry) => Ok(None),
            other => other,
        }
    })
    .await
    .map_err(|_| "Credential worker unavailable")?
    .map_err(|_| "System credential store unavailable".into())
}
