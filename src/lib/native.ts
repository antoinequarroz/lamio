"use client";

/*
 * What only the Mac app can do (Lamio in its Tauri window): make the Dock icon ask for attention,
 * bring the window to the front. In a browser, and on the iPhone, these do nothing.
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
