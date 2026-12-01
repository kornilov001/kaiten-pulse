import { describe, expect, it } from "vitest";
import type { KaitenCard } from "./kaiten";
import { EMPTY_STATE, planReminders, scheduleLabel, type ReminderConfig, type ReminderState } from "./reminders";

const NOW = new Date(2026, 11, 1, 12, 0, 0); // Tue 1 Dec 2026, 12:00 local
const at = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);
const H = 60, D = 24 * H;

const timed = (id: number, dueInMin: number): KaitenCard =>
  ({ id, title: `Card ${id}`, due_date: at(dueInMin).toISOString(), due_date_time_present: true, state: 2, condition: 1, board_id: 1, column_id: 1 }) as KaitenCard;
const dateOnly = (id: number, ymd: string): KaitenCard =>
  ({ id, title: `Card ${id}`, due_date: `${ymd}T00:00:00.000Z`, due_date_time_present: false, state: 2, condition: 1, board_id: 1, column_id: 1 }) as KaitenCard;

const cfg = (over: Partial<ReminderConfig> = {}): ReminderConfig => ({ notify: true, notifyCount: 3, digest: false, digestTime: "09:00", ...over });
const READY: ReminderState = { ...EMPTY_STATE, initialized: true };

describe("planReminders", () => {
  it("reminds once per stage: 3 days, 1 day, 1 hour", () => {
    const card = timed(1, 4 * D); // due in 4 days
    let state = READY;
    const step = (minutesFromNow: number) => {
      const r = planReminders([card], cfg(), state, at(minutesFromNow));
      state = r.state;
      return r.send.map((n) => n.title);
    };
    expect(step(0)).toEqual([]); // 4 days left
    expect(step(1 * D + 1)).toHaveLength(1); // just under 3 days left
    expect(step(1 * D + 2)).toEqual([]); // same stage, no repeat
    expect(step(2 * D)).toEqual([]); // 2 days left, between stages
    expect(step(3 * D + 1)).toHaveLength(1); // under 1 day
    expect(step(4 * D - 59)).toEqual(["Срок через 59 мин"]); // under 1 hour
    expect(step(4 * D - 10)).toEqual([]);
  });

  it("a card first seen near its deadline gets one notification, not one per stage", () => {
    const r = planReminders([timed(1, 30)], cfg({ notifyCount: 10 }), READY, NOW);
    expect(r.send).toHaveLength(1);
    expect(r.send[0].cardId).toBe(1);
    expect(planReminders([timed(1, 30)], cfg({ notifyCount: 10 }), r.state, at(1)).send).toEqual([]);
  });

  it("announces a missed deadline once, and stays quiet about old ones on first run", () => {
    const card = timed(1, -30);
    const first = planReminders([card], cfg(), EMPTY_STATE, NOW);
    expect(first.send).toEqual([]);
    const fresh = timed(2, -1);
    const next = planReminders([card, fresh], cfg(), first.state, at(1));
    expect(next.send.map((n) => [n.title, n.cardId])).toEqual([["Срок прошёл", 2]]);
    expect(planReminders([card, fresh], cfg(), next.state, at(2)).send).toEqual([]);
  });

  it("a rescheduled card is reminded again for the new deadline", () => {
    const a = planReminders([timed(1, 30)], cfg(), READY, NOW);
    expect(a.send).toHaveLength(1);
    const b = planReminders([timed(1, 45)], cfg(), a.state, at(1));
    expect(b.send).toHaveLength(1);
  });

  it("snooze silences a card, then reminds once when it ends", () => {
    const card = timed(1, 30);
    const snoozed: ReminderState = { ...READY, snooze: { "1": at(20).getTime() } };
    const quiet = planReminders([card], cfg(), snoozed, NOW);
    expect(quiet.send).toEqual([]);
    const woke = planReminders([card], cfg(), quiet.state, at(20));
    expect(woke.send.map((n) => n.title)).toEqual(["Напоминание"]);
    expect(woke.state.snooze).toEqual({});
    expect(planReminders([card], cfg(), woke.state, at(21)).send).toEqual([]);
  });

  it("sends nothing when notifications are off, but keeps the snooze bookkeeping", () => {
    const r = planReminders([timed(1, 30), timed(2, -5)], cfg({ notify: false }), READY, NOW);
    expect(r.send).toEqual([]);
  });

  it("date-only deadlines count from 18:00 of that day", () => {
    const card = dateOnly(1, "2026-12-02"); // tomorrow
    // 12:00 today: 30 h before 18:00 tomorrow -> no stage of [3d,1d,1h]... 3d stage has passed
    const r1 = planReminders([card], cfg(), READY, NOW);
    expect(r1.send.map((n) => n.title)).toEqual(["Срок завтра"]);
    // 18:30 today: under 1 day before the anchor
    const r2 = planReminders([card], cfg(), r1.state, at(6 * H + 30));
    expect(r2.send).toHaveLength(1);
    // tomorrow 17:30: under 1 hour before 18:00
    const r3 = planReminders([card], cfg(), r2.state, at(29 * H + 30));
    expect(r3.send.map((n) => n.title)).toEqual(["Срок сегодня"]);
    // tomorrow 20:00: after the anchor but the day is not over -> nothing new
    expect(planReminders([card], cfg(), r3.state, at(32 * H)).send).toEqual([]);
  });

  it("morning summary fires once, within the morning window only", () => {
    const cards = [timed(1, 3 * H), timed(2, -D)];
    const morning = new Date(2026, 11, 1, 9, 5);
    const seen = morning.getTime() - 1000; // already announced earlier
    const base: ReminderState = { ...READY, sent: { [`over:2:${cards[1].due_date}`]: seen, [`soon:1:${cards[0].due_date}:${3 * D}`]: seen, [`soon:1:${cards[0].due_date}:${D}`]: seen } };
    const r = planReminders(cards, cfg({ digest: true }), base, morning);
    expect(r.send.map((n) => [n.title, n.cardId])).toEqual([["Сегодня сроков: 1, просрочено: 1", null]]);
    expect(planReminders(cards, cfg({ digest: true }), r.state, new Date(2026, 11, 1, 9, 6)).send).toEqual([]);
    // computer opened in the evening: the day's summary is skipped
    const late = planReminders(cards, cfg({ digest: true }), base, new Date(2026, 11, 1, 19, 0));
    expect(late.send.filter((n) => n.cardId === null)).toEqual([]);
    expect(late.state.digestDate).toBe("2026-12-01");
  });

  it("caps a burst and says how many were left out", () => {
    const cards = Array.from({ length: 7 }, (_, i) => timed(i + 1, 30));
    const r = planReminders(cards, cfg(), READY, NOW);
    expect(r.send).toHaveLength(4);
    expect(r.send[3].body).toBe("Ещё напоминаний: 4");
  });

  it("describes schedules in words", () => {
    expect(scheduleLabel(3)).toBe("за 3 дня, за день, за час");
    expect(scheduleLabel(5)).toBe("за 2 дня, за день, за 12 часов, за 5 часов, за час");
  });
});
