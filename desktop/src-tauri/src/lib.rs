// Lamio pour Mac et pour iPhone : une fenêtre qui ouvre le Lamio en ligne.
//
// L'app n'embarque qu'une page d'attente (ui/index.html) : elle vérifie que le serveur répond, puis
// lui passe la fenêtre. Une mise à jour du serveur met donc à jour l'app. Si le serveur est
// injoignable, la page le dit et réessaie, au lieu de laisser une fenêtre blanche.
// Pour viser un autre serveur : LAMIO_URL=https://… npm run build
use tauri::{
    webview::NewWindowResponse, AppHandle, Runtime, Url, WebviewUrl, WebviewWindowBuilder,
};
use tauri_plugin_opener::OpenerExt;

const DEFAULT_URL: &str = "https://lamio.postmelo.ch";

/// Chosen when the app is built, so a double-clicked app needs no settings.
fn home() -> Url {
    option_env!("LAMIO_URL")
        .and_then(|url| url.parse().ok())
        .unwrap_or_else(|| DEFAULT_URL.parse().expect("adresse par défaut valide"))
}

/// The Compte Postmelo, where the sign-in happens: it stays in the window, so the session lands in the app.
/// Pour un autre service de compte : COMPTE_URL=https://… npm run build
const DEFAULT_ACCOUNT_URL: &str = "https://compte.postmelo.ch";

fn account_host() -> Option<String> {
    option_env!("COMPTE_URL")
        .unwrap_or(DEFAULT_ACCOUNT_URL)
        .parse::<Url>()
        .ok()
        .and_then(|url| url.host_str().map(str::to_owned))
}

/// Through the plugin instance: on the iPhone it asks iOS to open the link (Safari, Mail). The plain
/// `tauri_plugin_opener::open_url` function starts a process, which an iPhone app may not do.
fn open_in_browser<R: Runtime>(app: &AppHandle<R>, url: &Url) {
    if matches!(url.scheme(), "http" | "https" | "mailto") {
        let _ = app.opener().open_url(url.as_str(), None::<&str>);
    }
}

/// On the iPhone a link can't ask for a new tab (no `on_new_window` there): such links are sent
/// through the window instead, where `on_navigation` hands them to the browser.
#[cfg(mobile)]
const SAME_WINDOW_LINKS: &str = r#"
(() => {
  window.open = (url) => { if (url) window.location.assign(url); return null; };
  document.addEventListener("click", (event) => {
    const link = event.target instanceof Element ? event.target.closest("a[target=_blank]") : null;
    if (!link || !link.href || event.defaultPrevented) return;
    event.preventDefault();
    window.location.assign(link.href);
  });
})();
"#;

/// What a touched notification may open on the iPhone, and the script that tells the Lamio page.
/// Nothing of Tauri in there, so its tests run on any machine.
#[cfg(any(target_os = "ios", test))]
mod open;

/// iPhone push notifications. The native side (main.mm) asks iOS for permission and for the device's
/// push token, then hands it to `lamio_push_token_ready`. The token is given to the Lamio page, which
/// registers it with the server (/api/push/devices) under the signed-in account. The window loads a
/// remote site and has no access to app commands, so the token goes in as a script, not through IPC.
/// A touched notification goes the same way: main.mm hands the page it is about (the `url` the
/// server put in the notification) to `lamio_open_path`, and the Lamio page gets it as a script.
#[cfg(target_os = "ios")]
mod push {
    use crate::open::Waiting;
    use std::ffi::{c_char, CStr};
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{Mutex, OnceLock};
    use std::time::Instant;
    use tauri::{AppHandle, Manager, Wry};

    static TOKEN: Mutex<Option<String>> = Mutex::new(None);
    static APP: OnceLock<AppHandle<Wry>> = OnceLock::new();
    /// The page of a touched notification, until a Lamio page has it.
    static OPEN: Mutex<Option<Waiting>> = Mutex::new(None);
    /// True when the page now in the window arrived from Lamio's host.
    static FROM_LAMIO: AtomicBool = AtomicBool::new(false);
    /// True while the window shows a loaded Lamio page (not the waiting page, not the sign-in).
    static ON_LAMIO: AtomicBool = AtomicBool::new(false);

    pub fn script() -> Option<String> {
        let token = TOKEN.lock().ok()?.clone()?;
        // Hexadecimal only, so it can't break out of the string.
        if !token.chars().all(|c| c.is_ascii_hexdigit()) {
            return None;
        }
        Some(format!("window.__LAMIO_PUSH_TOKEN__ = \"{token}\"; window.dispatchEvent(new Event(\"lamio-push-token\"));"))
    }

    pub fn attach(app: &AppHandle<Wry>) {
        let _ = APP.set(app.clone());
    }

    /// Called by main.mm once iOS has given the token (on every launch, it may change).
    #[no_mangle]
    pub extern "C" fn lamio_push_token_ready(token: *const c_char) {
        if token.is_null() {
            return;
        }
        let token = unsafe { CStr::from_ptr(token) }
            .to_string_lossy()
            .to_lowercase();
        if let Ok(mut slot) = TOKEN.lock() {
            *slot = Some(token);
        }
        if let (Some(app), Some(js)) = (APP.get(), script()) {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.eval(&js);
            }
        }
    }

    /// Told at each step of a page load (see `on_page_load` below): `on_lamio` says whether the
    /// address the window gives at that step is Lamio's. True when a Lamio page has just finished
    /// loading: the page of a notification that waits is for it.
    /// That address is only surely the page's own when the page arrives. From the moment a page
    /// starts to leave, the window gives the address it is going to, also when its own load ends
    /// (the sign-in page that sends back to Lamio as it loads). So a page is Lamio's when it
    /// arrived from Lamio and is still there once loaded.
    pub fn page_load(on_lamio: bool, finished: bool) -> bool {
        if !finished {
            FROM_LAMIO.store(on_lamio, Ordering::Relaxed);
        }
        let loaded = finished && on_lamio && FROM_LAMIO.load(Ordering::Relaxed);
        // False again as soon as another page arrives.
        ON_LAMIO.store(loaded, Ordering::Relaxed);
        loaded
    }

    /// The script that opens the page that waits, for the Lamio page that is in the window now.
    /// The page is forgotten once its time has passed (see open.rs): a reload later on opens
    /// nothing.
    pub fn open_script() -> Option<String> {
        let mut slot = OPEN.lock().ok()?;
        let js = slot.as_mut()?.hand_over(Instant::now());
        if js.is_none() {
            *slot = None;
        }
        js
    }

    /// Called by main.mm when a notification is touched, with the `url` of the notification.
    /// When the touch launches the app, iOS may give it twice (launch options, then the
    /// notification delegate): the same page twice is harmless.
    #[no_mangle]
    pub extern "C" fn lamio_open_path(path: *const c_char) {
        if path.is_null() {
            return;
        }
        let path = unsafe { CStr::from_ptr(path) }
            .to_string_lossy()
            .into_owned();
        // What is not a page of Lamio stops here, and never replaces a page that waits.
        let Some(waiting) = Waiting::new(path) else {
            return;
        };
        if let Ok(mut slot) = OPEN.lock() {
            *slot = Some(waiting);
        }
        // A Lamio page is there: it opens now. Otherwise the next Lamio page that loads takes it
        // (after the waiting page at launch, after the sign-in with the Compte Postmelo).
        if !ON_LAMIO.load(Ordering::Relaxed) {
            return;
        }
        if let Some(app) = APP.get() {
            if let Some(window) = app.get_webview_window("main") {
                if let Some(js) = open_script() {
                    let _ = window.eval(&js);
                }
            }
        }
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default().plugin(tauri_plugin_opener::init());
    // Mac notifications: the plugin gives the window the browser's Notification interface, so Lamio's
    // own code (a message, a new mail) shows a real Mac notification.
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_notification::init());
    builder
        .setup(|app| {
            let home = home();
            let host = home.host_str().map(str::to_owned);
            let account = account_host();
            // Lamio itself (and only Lamio) may notify, set the count on the Dock icon, make the icon
            // bounce while a call rings, and bring its own window back to the front (a call answered
            // from a notification): these commands and no other.
            #[cfg(desktop)]
            {
                use tauri::{ipc::CapabilityBuilder, Manager};
                let mut site = home.clone();
                site.set_path("/*");
                app.add_capability(
                    CapabilityBuilder::new("lamio-site")
                        .remote(site.to_string())
                        .window("main")
                        .permission("notification:default")
                        .permission("core:window:allow-set-badge-count")
                        .permission("core:window:allow-request-user-attention")
                        .permission("core:window:allow-set-focus")
                        .permission("core:window:allow-show")
                        .permission("core:window:allow-unminimize"),
                )?;
            }
            #[cfg(target_os = "ios")]
            push::attach(app.handle());
            let for_new_window = app.handle().clone();
            let for_navigation = app.handle().clone();
            let builder =
                WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()));
            #[cfg(mobile)]
            let builder = builder.initialization_script(SAME_WINDOW_LINKS);
            // On the iPhone the window is the whole screen: a size would shrink it.
            #[cfg(desktop)]
            let builder = builder
                .inner_size(1240.0, 820.0)
                .min_inner_size(420.0, 560.0);
            // A window minimized or hidden for a few minutes must still ring: by default the system
            // pauses its page, and a call or a message then waits until the window comes back
            // (macOS 14 and later; older systems keep their behaviour).
            #[cfg(desktop)]
            let builder = builder
                .background_throttling(tauri::utils::config::BackgroundThrottlingPolicy::Disabled);
            // Each time a Lamio page has loaded, it gets the push token if iOS already gave one, and
            // the page of a touched notification if one waits.
            #[cfg(target_os = "ios")]
            let builder = {
                let lamio = host.clone();
                builder.on_page_load(move |window, payload| {
                    // The waiting page (tauri://localhost) is never Lamio, even when Lamio is a
                    // development server on localhost.
                    let on_lamio = payload.url().scheme() != "tauri"
                        && payload.url().host_str().map(str::to_owned) == lamio;
                    let finished =
                        matches!(payload.event(), tauri::webview::PageLoadEvent::Finished);
                    // The token, as it always went. The page before Lamio may get it for nothing
                    // when it is already on its way there: the Lamio page that follows gets it again.
                    if on_lamio && finished {
                        if let Some(js) = push::script() {
                            let _ = window.eval(&js);
                        }
                    }
                    // The page of a notification only goes to a page that surely is Lamio's (see
                    // `push::page_load`): unlike the token, it is not given again at each load.
                    if push::page_load(on_lamio, finished) {
                        if let Some(js) = push::open_script() {
                            let _ = window.eval(&js);
                        }
                    }
                })
            };
            builder
                .title("Lamio")
                // Tells the waiting page which server to reach.
                .initialization_script(format!("window.__LAMIO_URL__ = {:?};", home.as_str()))
                // Links that ask for a new tab (Cairn, Metricove, a link in a message) go to the browser.
                .on_new_window(move |url, _features| {
                    open_in_browser(&for_new_window, &url);
                    NewWindowResponse::Deny
                })
                // The window itself never leaves Lamio, except to sign in with the Compte Postmelo.
                .on_navigation(move |url| {
                    // The waiting page is served by the app itself (tauri://localhost).
                    let target = url.host_str().map(str::to_owned);
                    let inside = matches!(url.scheme(), "about" | "tauri")
                        || target == host
                        || (target.is_some() && target == account);
                    if !inside {
                        open_in_browser(&for_navigation, url);
                    }
                    inside
                })
                .build()?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("Lamio n'a pas pu démarrer");
}
