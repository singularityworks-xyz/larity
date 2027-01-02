//! Limit the idle pill's input to its center without resizing the WKWebView.
use block2::RcBlock;
use objc2::Message;
use objc2::{rc::Retained, runtime::AnyObject};
use objc2_app_kit::{NSEvent, NSEventMask, NSWindow};
use std::{
    cell::{Cell, RefCell},
    ptr::NonNull,
    rc::Rc,
};
use tauri::{Emitter, Manager};

thread_local! {
    static MONITORS: RefCell<Vec<Retained<AnyObject>>> = const { RefCell::new(Vec::new()) };
}

pub(super) fn clear() {
    for token in MONITORS.take() {
        // SAFETY: each token was returned by NSEvent and is removed exactly once.
        unsafe { NSEvent::removeMonitor(&token) };
    }
}

fn inside(dx: f64, y: f64, width: f64, height: f64, expanded: bool) -> bool {
    let half = if expanded { width * 0.5 } else { 48. };
    (0.0..height).contains(&y) && dx.abs() <= half
}

fn configure(window: &NSWindow, expanded: bool, app: tauri::AppHandle) {
    clear();
    // WKWebView can miss pointerenter when AppKit re-enables input underneath
    // a stationary cursor. Deliver the boundary crossing itself, without focus.
    let native = window.retain();
    let last = Cell::new(None);
    let update = Rc::new(move || {
        let frame = native.frame();
        let cursor = NSEvent::mouseLocation();
        let dx = cursor.x - (frame.origin.x + frame.size.width * 0.5);
        let hovered = inside(
            dx,
            cursor.y - frame.origin.y,
            frame.size.width,
            frame.size.height,
            expanded,
        );
        let ignore = !expanded && dx.abs() > 48.;
        if native.ignoresMouseEvents() != ignore {
            native.setIgnoresMouseEvents(ignore);
        }
        if last.replace(Some(hovered)) != Some(hovered) {
            let _ = app.emit_to(super::PILL, "island:hover", hovered);
        }
    });
    window.setAcceptsMouseMovedEvents(true);
    let local_update = update.clone();
    let global_update = update.clone();
    let local = RcBlock::new(move |event: NonNull<NSEvent>| {
        local_update();
        event.as_ptr()
    });
    let global = RcBlock::new(move |_: NonNull<NSEvent>| global_update());
    let mask = NSEventMask::MouseMoved | NSEventMask::LeftMouseUp;
    // SAFETY: the local handler always returns the original event unchanged.
    let local = unsafe { NSEvent::addLocalMonitorForEventsMatchingMask_handler(mask, &local) };
    let global = NSEvent::addGlobalMonitorForEventsMatchingMask_handler(mask, &global);
    MONITORS.set(local.into_iter().chain(global).collect());
    update();
}

pub(super) fn apply(window: &tauri::WebviewWindow, expanded: bool) -> Result<(), String> {
    let target = window.clone();
    window
        .run_on_main_thread(move || {
            if let Ok(handle) = target.ns_window() {
                // SAFETY: Tauri owns this window and the closure runs on the AppKit main thread.
                let native = unsafe { &*handle.cast::<NSWindow>() };
                configure(native, expanded, target.app_handle().clone());
            }
        })
        .map_err(|e| e.to_string())
}

#[test]
fn compact_hover_only_starts_over_the_pill_and_expands_to_cover_controls() {
    for (x, y, compact, wide) in [
        (0., 22., true, true),
        (-47., 1., true, true),
        (49., 22., false, true),
        (-151., 21., false, true),
        (198., 18., false, true),
        (220., 21., false, false),
        (0., -1., false, false),
        (0., 44., false, false),
    ] {
        assert_eq!(inside(x, y, 432., 44., false), compact);
        assert_eq!(inside(x, y, 432., 44., true), wide);
    }
}
