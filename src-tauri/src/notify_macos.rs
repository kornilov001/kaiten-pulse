//! macOS notifications through UNUserNotificationCenter.
//!
//! The older NSUserNotification API (used by the stock notification plugin)
//! reports success but shows nothing on recent macOS, so this talks to the
//! current framework directly. If the system refuses (no permission, app not
//! in a bundle), the text is shown through `osascript` instead, so a reminder
//! is never silently lost; that fallback cannot react to clicks.
#![allow(unused_unsafe)]

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use block2::{DynBlock, RcBlock};
use objc2::rc::Retained;
use objc2::runtime::{Bool, ProtocolObject};
use objc2::{define_class, msg_send, DefinedClass, MainThreadMarker, MainThreadOnly};
use objc2_foundation::{NSBundle, NSError, NSObject, NSObjectProtocol, NSString};
use objc2_user_notifications::{
    UNAuthorizationOptions, UNMutableNotificationContent, UNNotification,
    UNNotificationDefaultActionIdentifier, UNNotificationPresentationOptions,
    UNNotificationRequest, UNNotificationResponse, UNNotificationSound,
    UNUserNotificationCenter, UNUserNotificationCenterDelegate,
};
use tauri::AppHandle;

/// Request identifiers look like "kp|<card id or empty>|<nanos>".
const ID_PREFIX: &str = "kp";

static READY: AtomicBool = AtomicBool::new(false);

struct Ivars {
    app: AppHandle,
}

define_class!(
    // SAFETY: NSObject has no subclassing requirements; the class has no Drop.
    #[unsafe(super(NSObject))]
    #[ivars = Ivars]
    #[name = "KaitenPulseNotificationDelegate"]
    #[thread_kind = MainThreadOnly]
    struct Delegate;

    unsafe impl NSObjectProtocol for Delegate {}

    unsafe impl UNUserNotificationCenterDelegate for Delegate {
        // Show the banner even while the popover is open and the app is active.
        #[unsafe(method(userNotificationCenter:willPresentNotification:withCompletionHandler:))]
        fn will_present(
            &self,
            _center: &UNUserNotificationCenter,
            _notification: &UNNotification,
            done: &DynBlock<dyn Fn(UNNotificationPresentationOptions)>,
        ) {
            let options = UNNotificationPresentationOptions::Banner
                | UNNotificationPresentationOptions::List
                | UNNotificationPresentationOptions::Sound;
            done.call((options,));
        }

        // The user clicked a notification (or dismissed it).
        #[unsafe(method(userNotificationCenter:didReceiveNotificationResponse:withCompletionHandler:))]
        fn did_receive(
            &self,
            _center: &UNUserNotificationCenter,
            response: &UNNotificationResponse,
            done: &DynBlock<dyn Fn()>,
        ) {
            let action = response.actionIdentifier().to_string();
            let default_action = unsafe { UNNotificationDefaultActionIdentifier }.to_string();
            if action == default_action {
                let id = response.notification().request().identifier().to_string();
                let mut parts = id.split('|');
                if parts.next() == Some(ID_PREFIX) {
                    let card_id = parts.next().and_then(|s| s.parse::<i64>().ok());
                    crate::notify::clicked(&self.ivars().app, card_id);
                }
            }
            done.call(());
        }
    }
);

impl Delegate {
    fn new(mtm: MainThreadMarker, app: AppHandle) -> Retained<Self> {
        let this = Self::alloc(mtm).set_ivars(Ivars { app });
        unsafe { msg_send![super(this), init] }
    }
}

fn error_text(error: *mut NSError) -> Option<String> {
    unsafe { error.as_ref() }.map(|e| e.localizedDescription().to_string())
}

/// Call once from the main thread at startup: installs the click handler and
/// asks the user for permission (macOS shows its own dialog the first time).
pub fn init(app: &AppHandle) {
    // The framework throws for a bare executable (`tauri dev`): it needs an app bundle.
    if unsafe { NSBundle::mainBundle().bundleIdentifier() }.is_none() {
        log::warn!("notifications: not running from an app bundle, using the osascript fallback");
        return;
    }
    let Some(mtm) = MainThreadMarker::new() else {
        log::warn!("notifications: init called off the main thread");
        return;
    };

    let center = unsafe { UNUserNotificationCenter::currentNotificationCenter() };
    let delegate = Delegate::new(mtm, app.clone());
    unsafe { center.setDelegate(Some(ProtocolObject::from_ref(&*delegate))) };
    // The center keeps only a weak reference; the delegate must live as long as the app.
    std::mem::forget(delegate);

    let on_answer = RcBlock::new(|granted: Bool, error: *mut NSError| match error_text(error) {
        Some(e) => log::warn!("notifications: permission request failed: {e}"),
        None => log::info!("notifications: permission granted = {}", granted.as_bool()),
    });
    unsafe {
        center.requestAuthorizationWithOptions_completionHandler(
            UNAuthorizationOptions::Alert | UNAuthorizationOptions::Sound,
            &on_answer,
        );
    }
    READY.store(true, Ordering::SeqCst);
}

pub fn send(title: &str, body: &str, card_id: Option<i64>) {
    if !READY.load(Ordering::SeqCst) {
        fallback(title, body);
        return;
    }
    let content = unsafe { UNMutableNotificationContent::new() };
    unsafe {
        content.setTitle(&NSString::from_str(title));
        content.setBody(&NSString::from_str(body));
        content.setSound(Some(&UNNotificationSound::defaultSound()));
    }
    let nanos = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    let card = card_id.map(|i| i.to_string()).unwrap_or_default();
    let id = format!("{ID_PREFIX}|{card}|{nanos}");
    let request = unsafe {
        UNNotificationRequest::requestWithIdentifier_content_trigger(&NSString::from_str(&id), &content, None)
    };

    let (title, body) = (title.to_string(), body.to_string());
    let on_added = RcBlock::new(move |error: *mut NSError| match error_text(error) {
        Some(e) => {
            log::warn!("notifications: system refused to show a notification: {e}");
            fallback(&title, &body);
        }
        None => log::info!("notifications: shown"),
    });
    unsafe {
        UNUserNotificationCenter::currentNotificationCenter()
            .addNotificationRequest_withCompletionHandler(&request, Some(&on_added));
    }
}

/// AppleScript's `display notification`: works without our own permission,
/// but appears under Script Editor's name and cannot open the card on click.
fn fallback(title: &str, body: &str) {
    let quote = |s: &str| s.replace('\\', "\\\\").replace('"', "\\\"").replace(['\n', '\r'], " ");
    let script = format!("display notification \"{}\" with title \"{}\"", quote(body), quote(title));
    match std::process::Command::new("/usr/bin/osascript").arg("-e").arg(script).status() {
        Ok(s) if s.success() => log::info!("notifications: shown through the osascript fallback"),
        Ok(s) => log::warn!("notifications: osascript fallback exited with {s}"),
        Err(e) => log::warn!("notifications: osascript fallback failed: {e}"),
    }
}
