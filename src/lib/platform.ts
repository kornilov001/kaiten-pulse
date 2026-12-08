import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { openUrl as tauriOpenUrl } from "@tauri-apps/plugin-opener";
import { enable, disable, isEnabled } from "@tauri-apps/plugin-autostart";
import { inTauri } from "./kaiten";

export async function openUrl(url: string) {
  if (inTauri) await tauriOpenUrl(url);
  else window.open(url, "_blank", "noopener");
}

export async function copyText(text: string) {
  await navigator.clipboard.writeText(text);
}

export async function setTrayStatus(title: string | null, tooltip: string) {
  if (inTauri) await invoke("set_tray_status", { title, tooltip });
}

export async function hidePopover() {
  if (inTauri) await invoke("hide_popover");
}

export async function quitApp() {
  if (inTauri) await invoke("quit_app");
}

export const autostart = {
  isEnabled: async () => (inTauri ? isEnabled() : false),
  set: async (on: boolean) => {
    if (!inTauri) return;
    if (on) await enable();
    else await disable();
  },
};

/** System notification; clicking it opens the popover on that card. */
export async function notify(title: string, body: string, cardId: number | null) {
  if (inTauri) await invoke("notify_card", { title, body, cardId });
}

/** Fires with the card id (or null for summaries) when a notification is clicked. */
export function onNotificationClicked(cb: (cardId: number | null) => void) {
  if (!inTauri) return () => {};
  const p = listen<number | null>("notification-clicked", (e) => cb(e.payload));
  return () => {
    p.then((un) => un());
  };
}

export function onAppEvent(name: "refresh-requested" | "open-settings" | "popover-shown", cb: () => void) {
  if (!inTauri) return () => {};
  const p = listen(name, cb);
  return () => {
    p.then((un) => un());
  };
}

export type HotkeyError = "invalid" | "no_modifier" | "reserved" | "taken";

/** Registers the global hotkey with the OS. Rejects with a HotkeyError string. */
export async function setHotkey(accelerator: string) {
  if (inTauri) await invoke("set_hotkey", { accelerator: accelerator || null });
}

// ---- error journal ----

import { error as pluginError, info as pluginInfo, warn as pluginWarn } from "@tauri-apps/plugin-log";

const text = (e: unknown) => (e instanceof Error ? `${e.message}${e.stack ? `\n${e.stack}` : ""}` : String(e));

/** Journal entries. Never pass card titles, comment texts or tokens here. */
export const journal = {
  info: (msg: string) => (inTauri ? pluginInfo(msg) : console.info(msg)),
  warn: (msg: string, e?: unknown) => {
    const line = e === undefined ? msg : `${msg}: ${text(e)}`;
    return inTauri ? pluginWarn(line) : console.warn(line);
  },
  error: (msg: string, e?: unknown) => {
    const line = e === undefined ? msg : `${msg}: ${text(e)}`;
    return inTauri ? pluginError(line) : console.error(line);
  },
};

/** Unexpected failures anywhere in the interface end up in the journal. */
export function captureUnhandledErrors() {
  window.addEventListener("error", (e) => journal.error("interface error", e.error ?? e.message));
  window.addEventListener("unhandledrejection", (e) => journal.error("unhandled failure", e.reason));
}

export async function copyJournal(): Promise<boolean> {
  if (!inTauri) return false;
  const tail = await invoke<string>("read_log");
  await navigator.clipboard.writeText(tail);
  return true;
}

export async function revealJournal() {
  if (inTauri) await invoke("reveal_log");
}
