import type { KaitenCard } from "./kaiten";
import { bucketOf, dueAt, durationRu, isDateOnly } from "./time";

/**
 * Reminder planning. Pure: takes cards, config and what was already sent,
 * returns what to send now and the new state. The runner in useCards feeds it
 * once a minute.
 */

const H = 60;
const D = 24 * H;

/** How many times to remind before a deadline → minutes before it. */
export const SCHEDULES: Record<number, number[]> = {
  1: [1 * H],
  3: [3 * D, 1 * D, 1 * H],
  5: [2 * D, 1 * D, 12 * H, 5 * H, 1 * H],
  10: [7 * D, 5 * D, 3 * D, 2 * D, 1 * D, 12 * H, 5 * H, 3 * H, 1 * H, 15],
};
export const REMINDER_COUNTS = [1, 3, 5, 10] as const;

export function leadLabel(min: number): string {
  if (min % D === 0) {
    const d = min / D;
    return d === 1 ? "за день" : `за ${d} ${d < 5 ? "дня" : "дней"}`;
  }
  if (min % H === 0) {
    const h = min / H;
    return h === 1 ? "за час" : `за ${h} ${h < 5 ? "часа" : "часов"}`;
  }
  return `за ${min} минут`;
}

export const scheduleLabel = (count: number) => (SCHEDULES[count] ?? SCHEDULES[3]).map(leadLabel).join(", ");

/** A deadline without a time means "that day": remind relative to 18:00, not midnight. */
const DATE_ONLY_ANCHOR_HOUR = 18;

export function reminderAnchor(c: KaitenCard): Date | null {
  const due = dueAt(c);
  if (!due) return null;
  if (!isDateOnly(c)) return due;
  return new Date(due.getFullYear(), due.getMonth(), due.getDate(), DATE_ONLY_ANCHOR_HOUR);
}

export interface ReminderState {
  /** notification key → time sent */
  sent: Record<string, number>;
  /** card id → remind again at this time; no other reminders until then */
  snooze: Record<string, number>;
  /** local date (YYYY-MM-DD) of the last morning summary */
  digestDate: string;
  /** false until the first run, which stays quiet about old overdue cards */
  initialized: boolean;
}

export const EMPTY_STATE: ReminderState = { sent: {}, snooze: {}, digestDate: "", initialized: false };

export interface ReminderConfig {
  notify: boolean;
  notifyCount: number;
  digest: boolean;
  digestTime: string; // "HH:MM"
}

export interface Outgoing {
  title: string;
  body: string;
  cardId: number | null;
}

const MAX_PER_RUN = 4;
const KEEP_SENT_MS = 45 * 86_400_000;
/** The summary is for the morning: if the computer wakes up later than this, skip the day. */
const DIGEST_WINDOW_MS = 4 * 3_600_000;

const localDate = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

function upcomingTitle(c: KaitenCard, now: Date): string {
  const due = dueAt(c)!;
  if (!isDateOnly(c)) return `Срок через ${durationRu(due.getTime() - now.getTime())}`;
  const b = bucketOf(c, now);
  if (b === "today") return "Срок сегодня";
  if (b === "tomorrow") return "Срок завтра";
  return `Срок через ${durationRu(due.getTime() - now.getTime())}`;
}

export function planReminders(
  cards: KaitenCard[],
  cfg: ReminderConfig,
  state: ReminderState,
  now: Date,
): { send: Outgoing[]; state: ReminderState } {
  const t = now.getTime();
  const sent = { ...state.sent };
  const snooze = { ...state.snooze };
  let digestDate = state.digestDate;
  const out: Outgoing[] = [];
  const stages = SCHEDULES[cfg.notifyCount] ?? SCHEDULES[3];
  const live = new Map(cards.map((c) => [String(c.id), c]));

  // Snoozed cards: one reminder when the snooze ends, nothing before that.
  for (const [id, until] of Object.entries(snooze)) {
    const c = live.get(id);
    if (!c) {
      if (until <= t) delete snooze[id]; // card is done or gone
      continue;
    }
    if (until > t) continue;
    delete snooze[id];
    if (cfg.notify) out.push({ title: "Напоминание", body: c.title, cardId: c.id });
    // stages that passed while snoozed are covered by this reminder
    const anchor = reminderAnchor(c);
    if (anchor) for (const lead of stages) if (anchor.getTime() - t <= lead * 60_000) sent[`soon:${c.id}:${c.due_date}:${lead}`] = t;
  }

  for (const c of cards) {
    const due = dueAt(c);
    const anchor = reminderAnchor(c);
    if (!due || !anchor || snooze[String(c.id)]) continue;

    if (due.getTime() < t) {
      const key = `over:${c.id}:${c.due_date}`;
      if (!sent[key]) {
        sent[key] = t;
        if (cfg.notify && state.initialized) out.push({ title: "Срок прошёл", body: c.title, cardId: c.id });
      }
      continue;
    }

    // Stages whose moment has come. Only the latest one is announced, so a
    // card first seen close to its deadline produces one notification, not several.
    const left = anchor.getTime() - t;
    const passed = stages.filter((lead) => left <= lead * 60_000);
    if (!passed.length) continue;
    const latest = Math.min(...passed);
    const fresh = !sent[`soon:${c.id}:${c.due_date}:${latest}`];
    for (const lead of passed) sent[`soon:${c.id}:${c.due_date}:${lead}`] ??= t;
    if (fresh && cfg.notify) out.push({ title: upcomingTitle(c, now), body: c.title, cardId: c.id });
  }

  // Morning summary, once a day.
  const [hh, mm] = cfg.digestTime.split(":").map(Number);
  const digestAt = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hh || 0, mm || 0).getTime();
  const today = localDate(now);
  if (cfg.digest && digestDate !== today && t >= digestAt) {
    digestDate = today;
    if (t - digestAt <= DIGEST_WINDOW_MS) {
      const count = (b: string) => cards.filter((c) => bucketOf(c, now) === b).length;
      const todayN = count("today");
      const overdueN = count("overdue");
      if (todayN + overdueN > 0) {
        const parts = [todayN && `сегодня сроков: ${todayN}`, overdueN && `просрочено: ${overdueN}`].filter(Boolean).join(", ");
        const title = parts[0].toUpperCase() + parts.slice(1);
        const first = cards
          .filter((c) => bucketOf(c, now) === "today")
          .slice(0, 3)
          .map((c) => c.title)
          .join("\n");
        out.unshift({ title, body: first || "Откройте список, чтобы посмотреть просроченные", cardId: null });
      }
    }
  }

  let send = out;
  if (out.length > MAX_PER_RUN) {
    send = out.slice(0, MAX_PER_RUN - 1);
    send.push({ title: "Kaiten Pulse", body: `Ещё напоминаний: ${out.length - send.length}`, cardId: null });
  }

  for (const [k, when] of Object.entries(sent)) if (t - when > KEEP_SENT_MS) delete sent[k];

  return { send, state: { sent, snooze, digestDate, initialized: true } };
}
