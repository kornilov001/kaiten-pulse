import { useCallback, useEffect, useRef, useState } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { check, type Update } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";
import { inTauri } from "./kaiten";
import { journal } from "./platform";

export type UpdateStatus =
  | { kind: "idle" }
  | { kind: "checking" }
  | { kind: "current" }
  | { kind: "available"; version: string }
  | { kind: "installing"; version: string; percent: number | null }
  | { kind: "error"; message: string };

const CHECK_EVERY_MS = 6 * 3_600_000;

/** Checks for a new release at startup and every 6 hours; installs on request. */
export function useUpdater() {
  const [current, setCurrent] = useState("");
  const [status, setStatus] = useState<UpdateStatus>({ kind: "idle" });
  const found = useRef<Update | null>(null);
  const busy = useRef(false);

  /** `manual` = the user pressed the button, so failures are worth showing. */
  const checkNow = useCallback(async (manual = false) => {
    if (!inTauri || busy.current) return;
    busy.current = true;
    if (manual) setStatus({ kind: "checking" });
    try {
      const update = await check();
      found.current = update;
      if (update) setStatus({ kind: "available", version: update.version });
      else if (manual) setStatus({ kind: "current" });
    } catch (e) {
      if (manual) setStatus({ kind: "error", message: "Не удалось проверить обновления. Проверьте интернет и повторите." });
      journal.warn("update check failed", e);
    } finally {
      busy.current = false;
    }
  }, []);

  const install = useCallback(async () => {
    const update = found.current;
    if (!update || busy.current) return;
    busy.current = true;
    let total = 0, done = 0;
    setStatus({ kind: "installing", version: update.version, percent: null });
    try {
      await update.downloadAndInstall((ev) => {
        if (ev.event === "Started") total = ev.data.contentLength ?? 0;
        if (ev.event === "Progress") {
          done += ev.data.chunkLength;
          setStatus({ kind: "installing", version: update.version, percent: total ? Math.round((done / total) * 100) : null });
        }
      });
      journal.info(`updated to ${update.version}, restarting`);
      await relaunch();
    } catch (e) {
      journal.error("update install failed", e);
      setStatus({ kind: "error", message: "Обновление не установилось. Повторите позже или скачайте установщик заново." });
    } finally {
      busy.current = false;
    }
  }, []);

  useEffect(() => {
    if (!inTauri) return;
    getVersion().then(setCurrent);
    checkNow();
    const t = setInterval(() => checkNow(), CHECK_EVERY_MS);
    return () => clearInterval(t);
  }, [checkNow]);

  return { current, status, checkNow, install };
}

export type Updater = ReturnType<typeof useUpdater>;
