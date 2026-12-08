//! Deadline notifications that react to a click: clicking one opens the
//! popover on the card it is about. The stock notification plugin cannot
//! report clicks on desktop (and shows nothing on recent macOS), so macOS and
//! Windows use the native APIs directly; Linux falls back to the plugin.
//! Every attempt is written to the journal.

use tauri::{AppHandle, Emitter};

pub(crate) fn clicked(app: &AppHandle, card_id: Option<i64>) {
    log::info!("notifications: clicked");
    crate::show_popover(app);
    let _ = app.emit("notification-clicked", card_id);
}

#[tauri::command]
pub fn notify_card(app: AppHandle, title: String, body: String, card_id: Option<i64>) {
    send(app, title, body, card_id);
}

#[cfg(target_os = "macos")]
fn send(_app: AppHandle, title: String, body: String, card_id: Option<i64>) {
    crate::notify_macos::send(&title, &body, card_id);
}

#[cfg(target_os = "windows")]
fn send(app: AppHandle, title: String, body: String, card_id: Option<i64>) {
    use tauri_winrt_notification::Toast;
    // Toasts need an AppUserModelID known to Windows: the installer registers
    // ours; an uninstalled dev build borrows PowerShell's.
    let dev_build = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.display().to_string()))
        .is_some_and(|d| d.ends_with("target\\debug") || d.ends_with("target\\release"));
    let ident = app.config().identifier.clone();
    let app_id = if dev_build { Toast::POWERSHELL_APP_ID } else { ident.as_str() };

    let handle = app.clone();
    let shown = Toast::new(app_id)
        .title(&title)
        .text1(&body)
        .on_activated(move |_action| {
            clicked(&handle, card_id);
            Ok(())
        })
        .show();
    match shown {
        Ok(()) => log::info!("notifications: shown"),
        Err(e) => log::warn!("notifications: Windows refused to show a notification: {e}"),
    }
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn send(app: AppHandle, title: String, body: String, _card_id: Option<i64>) {
    use tauri_plugin_notification::NotificationExt;
    if let Err(e) = app.notification().builder().title(title).body(body).show() {
        log::warn!("notifications: not shown: {e}");
    }
    let _ = clicked; // click handling is not available here
}
