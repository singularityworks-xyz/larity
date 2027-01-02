//! Limit the idle pill's input to its center without resizing the WKWebView.
use block2::RcBlock;
use objc2::Message;
use objc2::{rc::Retained, runtime::AnyObject};
use objc2_app_kit::{NSEvent, NSEventMask, NSWindow};
use std::{cell::RefCell, ptr::NonNull};

thread_local! {
    static MONITORS: RefCell<Vec<Retained<AnyObject>>> = const { RefCell::new(Vec::new()) };
}

pub(super) fn clear() {
    for token in MONITORS.take() {
        // SAFETY: each token was returned by NSEvent and is removed exactly once.
        unsafe { NSEvent::removeMonitor(&token) };
    }
}

fn update(window: &NSWindow) {
    let frame = window.frame();
    let cursor = NSEvent::mouseLocation();
    let offset = cursor.x - (frame.origin.x + frame.size.width * 0.5);
    let ignore = offset.abs() > 48.;
    if window.ignoresMouseEvents() != ignore {
        window.setIgnoresMouseEvents(ignore);
    }
}

pub(super) fn configure(window: &NSWindow, expanded: bool) {
    clear();
    if expanded {
        window.setIgnoresMouseEvents(false);
        return;
    }
    // AppKit routes movement to the local monitor over Larity, and the global
    // monitor over other apps. Neither intercepts clicks or records coordinates.
    let local_window = window.retain();
    let global_window = window.retain();
    let local = RcBlock::new(move |event: NonNull<NSEvent>| {
        update(&local_window);
        event.as_ptr()
    });
    let global = RcBlock::new(move |_: NonNull<NSEvent>| update(&global_window));
    // SAFETY: the local handler always returns the original event unchanged.
    let local = unsafe {
        NSEvent::addLocalMonitorForEventsMatchingMask_handler(NSEventMask::MouseMoved, &local)
    };
    let global =
        NSEvent::addGlobalMonitorForEventsMatchingMask_handler(NSEventMask::MouseMoved, &global);
    MONITORS.set(local.into_iter().chain(global).collect());
    update(window);
}

pub(super) fn apply(window: &tauri::WebviewWindow, expanded: bool) -> Result<(), String> {
    let target = window.clone();
    window
        .run_on_main_thread(move || {
            if let Ok(handle) = target.ns_window() {
                // SAFETY: Tauri owns this window and the closure runs on the AppKit main thread.
                let native = unsafe { &*handle.cast::<NSWindow>() };
                configure(native, expanded);
            }
        })
        .map_err(|e| e.to_string())
}
