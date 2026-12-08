import { useCallback, useEffect, useRef, useState } from "react";
import { LazyStore } from "@tauri-apps/plugin-store";
import { getCard, getCardsWhere, getComments, inTauri, type KaitenCard, type KaitenUser } from "./kaiten";
import {
  commentEvents,
  fieldChanges,
  rolesKey,
  snapOf,
  wants,
  type ActivityConfig,
  type ActivityEvent,
  type Relation,
  type Snap,
} from "./activity";
import { journal, notify } from "./platform";

interface ActivityState {
  snaps: Record<string, Snap>;
  /** which roles the snapshots were taken for; a change means "start over quietly" */
  key: string;
  events: ActivityEvent[];
  unread: number;
  initialized: boolean;
}

const EMPTY: ActivityState = { snaps: {}, key: "", events: [], unread: 0, initialized: false };
const KEEP_EVENTS = 50;
const MAX_VANISHED_LOOKUPS = 10;
const MAX_NOTIFICATIONS = 4;

const store = inTauri ? new LazyStore("activity.json") : null;
let memory: ActivityState = inTauri
  ? EMPTY
  : {
      ...EMPTY,
      initialized: true,
      unread: 2,
      events: [
        { id: "demo1", at: Date.now() - 4 * 60_000, cardId: 4103, cardTitle: "Сверка моделей АР и ОВ, отметка +12.600", kind: "mention", text: "Вас упомянули. Мария Ким: посмотри, пожалуйста, коллизии на оси 7 до созвона" },
        { id: "demo2", at: Date.now() - 50 * 60_000, cardId: 4101, cardTitle: "Сдать раздел АР на экспертизу", kind: "moved", text: "Перенесена в «На согласовании»" },
        { id: "demo3", at: Date.now() - 26 * 3_600_000, cardId: 4107, cardTitle: "Подготовить спецификацию дверей", kind: "due", text: "Срок перенесён: 11 декабря" },
      ],
    };

async function load(): Promise<ActivityState> {
  if (!store) return memory;
  return { ...EMPTY, ...((await store.get<ActivityState>("state")) ?? {}) };
}

async function save(s: ActivityState) {
  if (!store) {
    memory = s;
    return;
  }
  await store.set("state", s);
  await store.save();
}

let queue: Promise<unknown> = Promise.resolve();
function exclusive<T>(job: () => Promise<T>): Promise<T> {
  const run = queue.then(job, job);
  queue = run.catch(() => {});
  return run;
}

/** Cards to watch, with the reason each one is watched. */
async function fetchWatched(me: KaitenUser, cfg: ActivityConfig, spaceIds: number[]) {
  const watched = new Map<number, { card: KaitenCard; rel: Relation }>();
  const add = (cards: KaitenCard[], role: keyof Relation) => {
    for (const card of cards) {
      const entry = watched.get(card.id) ?? { card, rel: { responsible: false, owner: false, member: false } };
      entry.rel[role] = true;
      watched.set(card.id, entry);
    }
  };
  if (cfg.roles.responsible) add(await getCardsWhere({ responsible_ids: me.id }, spaceIds), "responsible");
  if (cfg.roles.owner) add(await getCardsWhere({ owner_ids: me.id }, spaceIds), "owner");
  // No API finds mentions; they are looked for in comments of cards the user takes part in.
  if (cfg.roles.mentioned) add(await getCardsWhere({ member_ids: me.id }, spaceIds), "member");
  return watched;
}

/** One poll: compare with the previous snapshots, return the new events. */
async function poll(me: KaitenUser, cfg: ActivityConfig, spaceIds: number[]): Promise<ActivityEvent[]> {
  const key = rolesKey(cfg);
  if (!cfg.enabled || !key) return [];
  const watched = await fetchWatched(me, cfg, spaceIds);

  return exclusive(async () => {
    const state = await load();
    const now = Date.now();
    const events: ActivityEvent[] = [];
    const snaps: Record<string, Snap> = {};
    const baseline = !state.initialized || state.key !== key;

    for (const [id, { card, rel }] of watched) {
      snaps[id] = snapOf(card, rel);
      if (baseline) continue;
      const prev = state.snaps[id];
      const byMe = card.updater_id === me.id;

      if (!prev) {
        // appeared since the last poll: someone made the user responsible
        if (rel.responsible && card.owner_id !== me.id && !byMe && wants(cfg, rel, "assigned")) {
          events.push({ id: `a${id}:${now}`, at: now, cardId: card.id, cardTitle: card.title, kind: "assigned", text: "Вам назначена карточка" });
        }
        continue;
      }

      const { changes, commentsChanged } = fieldChanges(prev, card, byMe);
      for (const ch of changes) {
        if (wants(cfg, rel, ch.kind)) events.push({ id: `${ch.kind}${id}:${now}`, at: now, cardId: card.id, cardTitle: card.title, kind: ch.kind, text: ch.text });
      }
      if (commentsChanged && (wants(cfg, rel, "comment") || wants(cfg, rel, "mention"))) {
        try {
          const total = card.comments_total ?? 0;
          const comments = await getComments(card.id, Math.max(0, total - 30));
          events.push(...commentEvents(comments, card, rel, prev.lastCommentAt, { id: me.id, username: me.username }, cfg, now));
        } catch (e) {
          journal.warn("activity: comments not loaded", e);
          snaps[id].lastCommentAt = prev.lastCommentAt; // look again next time
          snaps[id].commentsTotal = prev.commentsTotal;
        }
      }
    }

    // Cards that left the live set: done, archived, deleted or reassigned.
    if (!baseline) {
      const vanished = Object.keys(state.snaps).filter((id) => !watched.has(Number(id)));
      for (const id of vanished.slice(0, MAX_VANISHED_LOOKUPS)) {
        const prev = state.snaps[id];
        if (!wants(cfg, prev.rel, "done")) continue;
        const card = await getCard(Number(id)).catch(() => null);
        if (!card || card.updater_id === me.id) continue;
        const archived = card.condition === 2 || card.archived;
        if (card.state === 3 || archived) {
          events.push({ id: `d${id}:${now}`, at: now, cardId: card.id, cardTitle: card.title, kind: "done", text: card.state === 3 ? "Карточка выполнена" : "Карточка отправлена в архив" });
        }
      }
    }

    await save({
      snaps,
      key,
      initialized: true,
      events: [...events.slice().reverse(), ...state.events].slice(0, KEEP_EVENTS),
      unread: state.unread + events.length,
    });
    return events;
  });
}

async function announce(events: ActivityEvent[]) {
  const shown = events.length > MAX_NOTIFICATIONS ? events.slice(0, MAX_NOTIFICATIONS - 1) : events;
  for (const e of shown) await notify(e.cardTitle, e.text, e.cardId);
  if (events.length > shown.length) await notify("Kaiten Pulse", `Ещё событий по карточкам: ${events.length - shown.length}`, null);
}

/** Polls for other people's actions and keeps the recent-events list for the interface. */
export function useActivity(cfg: ActivityConfig, spaceIds: number[], pollMinutes: number, me: KaitenUser | undefined) {
  const [events, setEvents] = useState<ActivityEvent[]>([]);
  const [unread, setUnread] = useState(0);
  const latest = useRef({ cfg, spaceIds });
  latest.current = { cfg, spaceIds };

  const refreshView = useCallback(async () => {
    const s = await exclusive(load);
    setEvents(s.events);
    setUnread(s.unread);
  }, []);

  const key = `${cfg.enabled}:${rolesKey(cfg)}:${spaceIds.join(",")}`;
  useEffect(() => {
    refreshView();
    if (!me) return;
    let stopped = false;
    const run = async () => {
      try {
        const fresh = await poll(me, latest.current.cfg, latest.current.spaceIds);
        if (stopped) return;
        if (fresh.length) {
          journal.info(`activity: ${fresh.length} new event(s)`);
          await announce(fresh);
        }
        await refreshView();
      } catch (e) {
        journal.warn("activity poll failed", e);
      }
    };
    run();
    const t = setInterval(run, pollMinutes * 60_000);
    return () => {
      stopped = true;
      clearInterval(t);
    };
  }, [me, key, pollMinutes, refreshView]);

  const markRead = useCallback(async () => {
    await exclusive(async () => {
      const s = await load();
      if (s.unread) await save({ ...s, unread: 0 });
    });
    setUnread(0);
  }, []);

  return { events, unread, markRead };
}
