"use client";

/*
 * What only the apps can do (Lamio in its Tauri window). On the Mac: make the Dock icon ask for
 * attention, bring the window to the front. On the iPhone: open the page a notification was about.
 * In a browser these do nothing.
 * The app lets the Lamio site call these few window commands, and nothing else (desktop/src-tauri/src/lib.rs).
 */

type TauriWindow = { __TAURI_INTERNALS__?: { invoke: (cmd: string, args?: object) => Promise<unknown> } };

function invoke(cmd: string, args: object) {
  if (typeof window === "undefined") return;
  try {
    void (window as unknown as TauriWindow).__TAURI_INTERNALS__?.invoke(cmd, args).catch(() => {});
  } catch {}
}

/** The Dock icon bounces until the window is looked at (an incoming call). */
export const askAttention = () => invoke("plugin:window|request_user_attention", { label: "main", value: { type: "Critical" } });

/** Stops the bouncing. */
export const stopAttention = () => invoke("plugin:window|request_user_attention", { label: "main", value: null });

/** The window comes back in front of the others (the call was answered from a notification). */
export function bringToFront() {
  invoke("plugin:window|unminimize", { label: "main" });
  invoke("plugin:window|show", { label: "main" });
  invoke("plugin:window|set_focus", { label: "main" });
}

type OpenWindow = Window & { __LAMIO_OPEN__?: string };

/** A page of Lamio, and nothing else: what a notification may ask the app to open. */
const PAGE = /^\/(?!\/)[\w\-./?=&%~+:@]{0,300}$/;

/**
 * In the iPhone app, touching a notification (a call, an event that starts, a mail) hands the page
 * the address it was about: window.__LAMIO_OPEN__, then the "lamio-open" event (see lib.rs).
 * Calls `open` with that address, now if it is already there and each time one arrives.
 * Returns the cleanup.
 */
export function onNativeOpen(open: (path: string) => void): () => void {
  const read = () => {
    const w = window as OpenWindow;
    const path = w.__LAMIO_OPEN__;
    if (typeof path !== "string") return;
    delete w.__LAMIO_OPEN__;
    if (PAGE.test(path)) open(path);
  };
  read();
  window.addEventListener("lamio-open", read);
  return () => window.removeEventListener("lamio-open", read);
}
