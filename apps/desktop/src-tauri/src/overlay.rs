use super::{VadState, audio};
use tauri::{
    Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
    utils::config::BackgroundThrottlingPolicy,
};

#[cfg(target_os = "macos")]
mod hit_test;

pub const PILL: &str = "meeting-pill";
const HEIGHT: u32 = 44;
const GAP: u32 = 9;

pub fn build(app: &tauri::AppHandle, label: &'static str) -> tauri::Result<WebviewWindow> {
    let pill = label == PILL;
    WebviewWindowBuilder::new(app, label, WebviewUrl::App("overlay.html".into()))
        .title(if pill { "Larity" } else { "Larity alerts" })
        .inner_size(
            if pill { pill_width(false) as f64 } else { 348. },
            HEIGHT as f64,
        )
        .decorations(false)
        .always_on_top(true)
        .resizable(false)
        .skip_taskbar(true)
        .shadow(false)
        .transparent(true)
        .accept_first_mouse(true)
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
        *window.state::<Placement>().lock().await = Anchor::default();
        let pill = build(window.app_handle(), PILL).map_err(|e| e.to_string())?;
        #[cfg(target_os = "macos")]
        pill.on_window_event(|event| {
            if matches!(event, tauri::WindowEvent::Destroyed) {
                hit_test::clear();
            }
        });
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

// Keep WKWebView's backing surface fixed. Resizing it after the spring has
// settled can present a stale, off-center frame on macOS.
fn pill_width(expanded: bool) -> u32 {
    if cfg!(target_os = "macos") || expanded {
        432
    } else {
        96
    }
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
    let width = px(if pill { pill_width(expanded) } else { 348 }).min(area.0);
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

// Fit and drag commands share one anchor for the lifetime of a meeting.
// Serialize both windows so a concurrent notice resize cannot reset a drag.
pub type Placement = tokio::sync::Mutex<Anchor>;

#[derive(Default)]
pub struct Anchor {
    x: i32,
    y: i32,
    stack_height: u32,
    expanded: bool,
}

impl Anchor {
    fn constrain(&mut self, area: (u32, u32), scale: f64) {
        let px = |v: u32| (v as f64 * scale).round() as u32;
        let side = (area.0.saturating_sub(px(432)) / 2) as i32;
        self.x = self.x.clamp(-side, side);
        // Leave space for a readable, scrollable notice even at the lower edge.
        self.y = self
            .y
            .clamp(0, area.1.saturating_sub(px(HEIGHT + GAP * 3 + 160)) as i32);
    }

    fn frame(
        &self,
        monitor: &tauri::Monitor,
        pill: bool,
    ) -> (PhysicalPosition<i32>, PhysicalSize<u32>) {
        let area = monitor.work_area();
        bounds(
            (area.position.x + self.x, area.position.y + self.y),
            (
                area.size.width,
                area.size.height.saturating_sub(self.y as u32),
            ),
            monitor.scale_factor(),
            pill,
            self.expanded,
            self.stack_height,
        )
    }
}

fn overlay_monitor(window: &WebviewWindow) -> Result<tauri::Monitor, String> {
    if let Some(monitor) = window.primary_monitor().map_err(|e| e.to_string())? {
        return Ok(monitor);
    }
    // Wayland does not require a compositor to designate a primary monitor.
    // A hidden overlay also has no current monitor until its first show.
    if let Some(main) = window.get_webview_window(audio::MAIN_WINDOW_LABEL)
        && let Some(monitor) = main.current_monitor().map_err(|e| e.to_string())?
    {
        return Ok(monitor);
    }
    window
        .available_monitors()
        .map_err(|e| e.to_string())?
        .into_iter()
        .next()
        .ok_or_else(|| "No display".into())
}

#[tauri::command]
pub async fn move_meeting_overlay(
    window: WebviewWindow,
    grip_x: f64,
    grip_y: f64,
) -> Result<(), String> {
    if window.label() != PILL {
        return Err("Pill required".into());
    }
    let placement = window.state::<Placement>();
    let mut anchor = placement.lock().await;
    let monitor = overlay_monitor(&window)?;
    let area = monitor.work_area();
    let scale = monitor.scale_factor();
    let cursor = window.cursor_position().map_err(|e| e.to_string())?;
    let (base, size) = bounds(
        (area.position.x, area.position.y),
        (area.size.width, area.size.height),
        scale,
        true,
        anchor.expanded,
        HEIGHT,
    );
    let previous_stack = anchor.frame(&monitor, false).1;
    let old = (anchor.x, anchor.y);
    anchor.x = (cursor.x - grip_x * scale - base.x as f64 - size.width as f64 / 2.).round() as i32;
    anchor.y = (cursor.y - grip_y * scale - base.y as f64).round() as i32;
    anchor.constrain((area.size.width, area.size.height), scale);
    if old == (anchor.x, anchor.y) {
        return Ok(());
    }
    let (position, _) = anchor.frame(&monitor, true);
    window.set_position(position).map_err(|e| e.to_string())?;
    if anchor.stack_height > 0
        && let Some(stack) = window.get_webview_window(audio::OVERLAY_WINDOW_LABEL)
    {
        let (position, size) = anchor.frame(&monitor, false);
        if previous_stack != size {
            stack.set_size(size).map_err(|e| e.to_string())?;
        }
        stack.set_position(position).map_err(|e| e.to_string())?;
    }
    Ok(())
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
    let placement = window.state::<Placement>();
    let mut anchor = placement.lock().await;
    if pill {
        anchor.expanded = expanded;
    } else {
        anchor.stack_height = height;
    }
    #[cfg(target_os = "macos")]
    if pill && height > 0 && window.is_visible().map_err(|e| e.to_string())? {
        return hit_test::apply(&window, expanded);
    }
    // A hidden native window has no hit target, unlike a transparent webview.
    if height == 0 {
        #[cfg(target_os = "macos")]
        if pill {
            window
                .run_on_main_thread(hit_test::clear)
                .map_err(|e| e.to_string())?;
        }
        return window.hide().map_err(|e| e.to_string());
    }
    let monitor = overlay_monitor(&window)?;
    let area = monitor.work_area();
    anchor.constrain((area.size.width, area.size.height), monitor.scale_factor());
    let (position, size) = anchor.frame(&monitor, pill);
    if pill
        && window.is_visible().map_err(|e| e.to_string())?
        && window.inner_size().map_err(|e| e.to_string())? == size
    {
        return Ok(());
    }
    window.set_size(size).map_err(|e| e.to_string())?;
    window.set_position(position).map_err(|e| e.to_string())?;
    #[cfg(target_os = "macos")]
    if pill {
        hit_test::apply(&window, expanded)?;
    }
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
    #[cfg(target_os = "macos")]
    #[test]
    fn hover_never_moves_or_resizes_the_mac_surface() {
        for scale in [1., 1.5, 2.] {
            let frame = |expanded| bounds((0, 0), (1512, 982), scale, true, expanded, HEIGHT);
            assert_eq!(frame(true), frame(false));
            assert_eq!(frame(false).1.width, (432. * scale) as u32);
        }
    }
    #[test]
    fn dragged_group_keeps_room_for_controls_and_alerts() {
        let mut anchor = Anchor {
            x: -3000,
            y: 3000,
            ..Default::default()
        };
        anchor.constrain((2880, 1800), 2.);
        assert_eq!((anchor.x, anchor.y), (-1008, 1338));
        anchor.constrain((320, 200), 1.);
        assert_eq!((anchor.x, anchor.y), (0, 0));
    }
    #[test]
    fn stack_clamps_to_small_displays() {
        let (p, d) = bounds((0, 0), (320, 450), 1., false, false, 1200);
        assert_eq!(d.width, 320);
        assert!(p.y + (d.height as i32) < 450);
    }
}
