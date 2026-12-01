//! Deadline notifications that react to a click: clicking one opens the
//! popover on the card it is about. The stock notification plugin cannot
//! report clicks on desktop, so macOS and Windows use the native libraries
//! directly; Linux falls back to the plugin (no click handling).

use tauri::{AppHandle, Emitter};

fn clicked(app: &AppHandle, card_id: Option<i64>) {
    crate::show_popover(app);
    let _ = app.emit("notification-clicked", card_id);
}

#[tauri::command]
pub fn notify_card(app: AppHandle, title: String, body: String, card_id: Option<i64>) {
    send(app, title, body, card_id);
}

#[cfg(target_os = "macos")]
fn send(app: AppHandle, title: String, body: String, card_id: Option<i64>) {
    use mac_notification_sys::{Notification, NotificationResponse};
    let ident = app.config().identifier.clone();
    // `send` blocks until the notification is clicked or dismissed.
    std::thread::spawn(move || {
        // In `tauri dev` the app has no registered bundle, borrow Terminal's.
        let _ = mac_notification_sys::set_application(if tauri::is_dev() {
            "com.apple.Terminal"
        } else {
            &ident
        });
        let response = Notification::new()
            .title(&title)
            .message(&body)
            .default_sound()
            .wait_for_click(true)
            .send();
        if matches!(
            response,
            Ok(NotificationResponse::Click) | Ok(NotificationResponse::ActionButton(_))
        ) {
            clicked(&app, card_id);
        }
    });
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
    let _ = Toast::new(app_id)
        .title(&title)
        .text1(&body)
        .on_activated(move |_action| {
            clicked(&handle, card_id);
            Ok(())
        })
        .show();
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn send(app: AppHandle, title: String, body: String, _card_id: Option<i64>) {
    use tauri_plugin_notification::NotificationExt;
    let _ = app.notification().builder().title(title).body(body).show();
    let _ = clicked; // click handling is not available here
}
