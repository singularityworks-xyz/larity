use futures_util::{SinkExt, StreamExt};
use std::time::Duration;
use tauri::{State, ipc::Channel};
use tokio::time::{Instant, sleep, timeout};
use tokio_tungstenite::{
    connect_async,
    tungstenite::{Message, client::IntoClientRequest, handshake::client::Request},
};

#[derive(Default)]
pub struct Notifications(std::sync::Mutex<Option<(String, tauri::async_runtime::JoinHandle<()>)>>);

fn request(origin: &str, token: &str) -> Result<Request, String> {
    let capabilities: serde_json::Value =
        serde_json::from_str(include_str!("../capabilities/default.json"))
            .map_err(|_| "Invalid scopes")?;
    let expected = format!("{}/*", origin.trim_end_matches('/'));
    let allowed = capabilities
        .as_array()
        .into_iter()
        .flatten()
        .filter(|c| c["identifier"] == "main")
        .flat_map(|c| c["permissions"].as_array().into_iter().flatten())
        .filter(|p| p["identifier"] == "http:default")
        .flat_map(|p| p["allow"].as_array().into_iter().flatten())
        .any(|item| item["url"] == expected);
    if !allowed {
        return Err("Unsupported notification origin".into());
    }
    let mut url = tauri::Url::parse(origin).map_err(|_| "Invalid origin")?;
    let scheme = match url.scheme() {
        "https" => "wss",
        "http" if matches!(url.host_str(), Some("localhost" | "127.0.0.1")) => "ws",
        _ => return Err("Secure notification endpoint required".into()),
    };
    url.set_scheme(scheme).map_err(|_| "Invalid scheme")?;
    url.set_path("/api/notifications");
    let mut req = url
        .as_str()
        .into_client_request()
        .map_err(|_| "Invalid endpoint")?;
    let mut auth =
        tokio_tungstenite::tungstenite::http::HeaderValue::from_str(&format!("Bearer {token}"))
            .map_err(|_| "Invalid credential")?;
    auth.set_sensitive(true);
    req.headers_mut().insert("Authorization", auth);
    Ok(req)
}

async fn stream(origin: String, token: String, events: Channel<serde_json::Value>) {
    let mut delay = 1;
    while let Ok(req) = request(&origin, &token) {
        if let Ok(Ok((mut socket, _))) = timeout(Duration::from_secs(10), connect_async(req)).await
        {
            let opened = Instant::now();
            if events
                .send(serde_json::json!({"type":"connected"}))
                .is_err()
            {
                return;
            }
            let mut ping = false;
            loop {
                match timeout(Duration::from_secs(30), socket.next()).await {
                    Ok(Some(Ok(Message::Text(text)))) => {
                        ping = false;
                        if let Ok(data) = serde_json::from_str::<serde_json::Value>(&text)
                            && data["type"] == "PRE_MEETING_BRIEF_READY"
                            && events.send(data).is_err()
                        {
                            return;
                        }
                    }
                    Ok(Some(Ok(Message::Close(_)))) | Ok(None) | Ok(Some(Err(_))) => break,
                    Ok(Some(Ok(_))) => ping = false,
                    Err(_) if !ping => {
                        ping = true;
                        if !matches!(
                            timeout(
                                Duration::from_secs(5),
                                socket.send(Message::Ping(Default::default()))
                            )
                            .await,
                            Ok(Ok(()))
                        ) {
                            break;
                        }
                    }
                    Err(_) => break,
                }
            }
            if opened.elapsed() >= Duration::from_secs(10) {
                delay = 1;
            }
        }
        sleep(Duration::from_secs(delay)).await;
        delay = (delay * 2).min(30);
    }
}

#[tauri::command]
pub fn notifications_start(
    window: tauri::WebviewWindow,
    state: State<'_, Notifications>,
    owner: String,
    origin: String,
    token: String,
    events: Channel<serde_json::Value>,
) -> Result<(), String> {
    if window.label() != crate::audio::MAIN_WINDOW_LABEL {
        return Err("Main window required".into());
    }
    request(&origin, &token)?;
    let mut current = state.0.lock().map_err(|_| "Notifications busy")?;
    if let Some((_, task)) = current.take() {
        task.abort();
    }
    *current = Some((
        owner,
        tauri::async_runtime::spawn(stream(origin, token, events)),
    ));
    Ok(())
}

#[tauri::command]
pub fn notifications_stop(state: State<'_, Notifications>, owner: String) {
    if let Ok(mut current) = state.0.lock()
        && current.as_ref().is_some_and(|(id, _)| id == &owner)
        && let Some((_, task)) = current.take()
    {
        task.abort();
    }
}

#[test]
fn credentials_only_go_to_the_approved_host_in_a_sensitive_header() {
    assert!(request("https://other.invalid", "private").is_err());
    let caps: serde_json::Value =
        serde_json::from_str(include_str!("../capabilities/default.json")).unwrap();
    let scope = caps[0]["permissions"]
        .as_array()
        .unwrap()
        .iter()
        .find(|v| v["identifier"] == "http:default")
        .unwrap();
    let origin = scope["allow"][0]["url"]
        .as_str()
        .unwrap()
        .trim_end_matches("/*");
    let req = request(origin, "private").unwrap();
    assert!(req.uri().query().is_none());
    assert!(req.headers()["authorization"].is_sensitive());
    assert_eq!(req.headers()["authorization"], "Bearer private");
}
