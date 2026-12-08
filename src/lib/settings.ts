import { LazyStore } from "@tauri-apps/plugin-store";
import { inTauri, type KaitenCard, type Role } from "./kaiten";
import { DEFAULT_ACTIVITY, type ActivityConfig } from "./activity";
import { EMPTY_STATE, planReminders, type ReminderConfig, type ReminderState } from "./reminders";

export const isMac = typeof navigator !== "undefined" && /Mac/i.test(navigator.platform);

export interface Settings {
  role: Role;
  spaceIds: number[];
  includeInQueue: boolean;
  showNoDue: boolean;
  pollMinutes: number;
  notify: boolean;
  /** How many reminders before a deadline: 1, 3, 5 or 10 (see SCHEDULES). */
  notifyCount: number;
  /** Morning summary of today's and overdue deadlines. */
  digest: boolean;
  digestTime: string;
  /** Notifications about other people's actions on my cards. */
  activity: ActivityConfig;
  autostartInitialized: boolean;
  cardUrlTemplate: string;
  /** Global hotkey, e.g. "Ctrl+Alt+KeyK"; empty = none. */
  hotkey: string;
}

export const DEFAULT_SETTINGS: Settings = {
  role: "responsible",
  spaceIds: [],
  includeInQueue: true,
  showNoDue: false,
  pollMinutes: 5,
  notify: true,
  notifyCount: 3,
  digest: true,
  digestTime: "09:00",
  activity: DEFAULT_ACTIVITY,
  autostartInitialized: false,
  cardUrlTemplate: "",
  hotkey: isMac ? "Alt+Super+KeyK" : "Ctrl+Alt+KeyK",
};

const store = inTauri ? new LazyStore("settings.json") : null;
const KEY = "settings";

export async function loadSettings(): Promise<Settings> {
  try {
    const raw = store ? await store.get<Partial<Settings>>(KEY) : JSON.parse(localStorage.getItem(KEY) ?? "null");
    const merged: Settings = { ...DEFAULT_SETTINGS, ...(raw ?? {}) };
    // nested defaults, so settings saved by an older version gain new options
    merged.activity = {
      ...DEFAULT_ACTIVITY,
      ...raw?.activity,
      roles: { ...DEFAULT_ACTIVITY.roles, ...raw?.activity?.roles },
      kinds: { ...DEFAULT_ACTIVITY.kinds, ...raw?.activity?.kinds },
    };
    return merged;
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export async function saveSettings(s: Settings): Promise<void> {
  if (store) {
    await store.set(KEY, s);
    await store.save();
  } else {
    try {
      localStorage.setItem(KEY, JSON.stringify(s));
    } catch {
      /* preview only */
    }
  }
}

// ---- reminder state (what was already announced, snoozes, last summary) ----


const reminderStore = inTauri ? new LazyStore("reminders.json") : null;
let memoryState: ReminderState = EMPTY_STATE; // browser preview

async function loadReminderState(): Promise<ReminderState> {
  if (!reminderStore) return memoryState;
  return { ...EMPTY_STATE, ...((await reminderStore.get<ReminderState>("state")) ?? {}) };
}

async function saveReminderState(s: ReminderState) {
  if (!reminderStore) {
    memoryState = s;
    return;
  }
  await reminderStore.set("state", s);
  await reminderStore.save();
}

// One reader-writer at a time: the minute ticker and a snooze click must not overwrite each other.
let queue: Promise<unknown> = Promise.resolve();
function exclusive<T>(job: () => Promise<T>): Promise<T> {
  const run = queue.then(job, job);
  queue = run.catch(() => {});
  return run;
}

/** Decide what to announce now and remember it. Returns notifications to show. */
export function runReminders(cards: KaitenCard[], cfg: ReminderConfig) {
  return exclusive(async () => {
    const plan = planReminders(cards, cfg, await loadReminderState(), new Date());
    await saveReminderState(plan.state);
    return plan.send;
  });
}

export function snoozeCard(cardId: number, until: Date | null) {
  return exclusive(async () => {
    const s = await loadReminderState();
    const snooze = { ...s.snooze };
    if (until) snooze[String(cardId)] = until.getTime();
    else delete snooze[String(cardId)];
    await saveReminderState({ ...s, snooze });
  });
}

export function getSnooze(cardId: number): Promise<number | null> {
  return exclusive(async () => (await loadReminderState()).snooze[String(cardId)] ?? null);
}
