use super::{VadState, audio};
use tauri::{
    Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
    utils::config::BackgroundThrottlingPolicy,
};

pub const PILL: &str = "meeting-pill";
const HEIGHT: u32 = 44;
const GAP: u32 = 9;

pub fn build(app: &tauri::AppHandle, label: &'static str) -> tauri::Result<WebviewWindow> {
    let pill = label == PILL;
    WebviewWindowBuilder::new(app, label, WebviewUrl::App("overlay.html".into()))
        .title(if pill { "Larity" } else { "Larity alerts" })
        .inner_size(if pill { 96. } else { 348. }, HEIGHT as f64)
        .decorations(false)
        .always_on_top(true)
        .resizable(false)
        .skip_taskbar(true)
        .shadow(false)
        .transparent(true)
        .focused(false)
        .visible(false)
        .visible_on_all_workspaces(true)
        .background_throttling(BackgroundThrottlingPolicy::Disabled)
        .build()
}

// The stack installs its event handlers before creating the interactive pill.
#[tauri::command]
pub async fn open_meeting_pill(window: WebviewWindow) -> Result<(), String> {
    if window.label() != audio::OVERLAY_WINDOW_LABEL {
        return Err("Overlay required".into());
    }
    if window.get_webview_window(PILL).is_none() {
        let pill = build(window.app_handle(), PILL).map_err(|e| e.to_string())?;
        pill.state::<VadState>().amplitude_listeners.acquire();
        if window
            .get_webview_window(audio::OVERLAY_WINDOW_LABEL)
            .is_none()
        {
            let _ = pill.close();
        }
    }
    Ok(())
}

fn bounds(
    origin: (i32, i32),
    area: (u32, u32),
    scale: f64,
    pill: bool,
    expanded: bool,
    height: u32,
) -> (PhysicalPosition<i32>, PhysicalSize<u32>) {
    let px = |v: u32| (f64::from(v) * scale).round() as u32;
    let top = px(if pill { GAP } else { GAP * 2 + HEIGHT });
    let width = px(if !pill {
        348
    } else if expanded {
        432
    } else {
        96
    })
    .min(area.0);
    let height = px(if pill { HEIGHT } else { height.min(720) })
        .min(area.1.saturating_sub(top + px(GAP)))
        .max(1);
    (
        PhysicalPosition::new(
            origin.0 + ((area.0 - width) / 2) as i32,
            origin.1 + top as i32,
        ),
        PhysicalSize::new(width, height),
    )
}

#[tauri::command]
pub async fn fit_meeting_overlay(
    window: WebviewWindow,
    expanded: bool,
    height: u32,
) -> Result<(), String> {
    let pill = window.label() == PILL;
    if !pill && window.label() != audio::OVERLAY_WINDOW_LABEL {
        return Err("Overlay required".into());
    }
    // A hidden native window has no hit target, unlike a transparent webview.
    if height == 0 {
        return window.hide().map_err(|e| e.to_string());
    }
    let monitor = window
        .primary_monitor()
        .map_err(|e| e.to_string())?
        .ok_or("No display")?;
    let area = monitor.work_area();
    let (position, size) = bounds(
        (area.position.x, area.position.y),
        (area.size.width, area.size.height),
        monitor.scale_factor(),
        pill,
        expanded,
        height,
    );
    if pill
        && window.is_visible().map_err(|e| e.to_string())?
        && window.inner_size().map_err(|e| e.to_string())? == size
    {
        return Ok(());
    }
    #[cfg(target_os = "macos")]
    if pill && window.is_visible().map_err(|e| e.to_string())? {
        // Separate size/position writes briefly leave the pill anchored on the left.
        let scale = monitor.scale_factor();
        let (done, result) = tokio::sync::oneshot::channel();
        let target = window.clone();
        window
            .run_on_main_thread(move || {
                let update = target.ns_window().map(|handle| {
                    // SAFETY: Tauri owns the NSWindow. All AppKit calls run on its main thread.
                    let native = unsafe { &*handle.cast::<objc2_app_kit::NSWindow>() };
                    let mut frame = native.frame();
                    let width = f64::from(size.width) / scale;
                    frame.origin.x += (frame.size.width - width) * 0.5;
                    frame.size.width = width;
                    native.setFrame_display(frame, true);
                });
                let _ = done.send(update);
            })
            .map_err(|e| e.to_string())?;
        return result
            .await
            .map_err(|e| e.to_string())?
            .map_err(|e| e.to_string());
    }
    window.set_size(size).map_err(|e| e.to_string())?;
    window.set_position(position).map_err(|e| e.to_string())?;
    if !window.is_visible().map_err(|e| e.to_string())? {
        window.show().map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn stack_and_pill_share_center_and_clear_system_bar() {
        for scale in [1., 1.25, 1.5, 2.] {
            let frame =
                |pill, expanded| bounds((-1920, 40), (1920, 1080), scale, pill, expanded, 240);
            let (stack, s) = frame(false, false);
            for expanded in [false, true] {
                let (p, d) = frame(true, expanded);
                assert!((2 * p.x + d.width as i32 + 1920).abs() <= 1);
                assert!((2 * stack.x + s.width as i32 + 1920).abs() <= 1);
                assert!(p.y > 40 && stack.y > p.y + d.height as i32);
            }
        }
    }
    #[test]
    fn stack_clamps_to_small_displays() {
        let (p, d) = bounds((0, 0), (320, 450), 1., false, false, 1200);
        assert_eq!(d.width, 320);
        assert!(p.y + (d.height as i32) < 450);
    }
}
