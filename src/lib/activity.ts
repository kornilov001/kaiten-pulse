import type { KaitenCard, KaitenComment } from "./kaiten";

/**
 * Notifications about what other people do with "my" cards.
 *
 * Kaiten's API has no personal notification feed and no mention search, so the
 * app keeps a snapshot of each watched card and compares it with the next
 * poll. This file is the pure part: what changed, and is it worth announcing.
 */

/** Why a card is watched. */
export interface Relation {
  responsible: boolean;
  owner: boolean;
  /** plain participant; such cards are watched only for mentions */
  member: boolean;
}

export type EventKind = "mention" | "comment" | "moved" | "due" | "done" | "blocked" | "assigned" | "edited";

export const EVENT_LABEL: Record<EventKind, string> = {
  mention: "Меня упомянули",
  comment: "Новый комментарий",
  moved: "Перенос в другую колонку",
  due: "Изменение срока",
  done: "Карточка выполнена или в архиве",
  blocked: "Блокировка и её снятие",
  assigned: "Мне назначили карточку",
  edited: "Другие изменения карточки",
};

/** Kinds the user can switch on and off ("mention" is governed by the role toggle). */
export const CONFIGURABLE_KINDS: Exclude<EventKind, "mention">[] = ["comment", "moved", "due", "done", "blocked", "assigned", "edited"];

export interface ActivityConfig {
  enabled: boolean;
  roles: { responsible: boolean; owner: boolean; mentioned: boolean };
  kinds: Record<Exclude<EventKind, "mention">, boolean>;
}

export const DEFAULT_ACTIVITY: ActivityConfig = {
  enabled: true,
  roles: { responsible: true, owner: true, mentioned: true },
  kinds: { comment: true, moved: true, due: true, done: true, blocked: true, assigned: true, edited: false },
};

export interface ActivityEvent {
  id: string;
  at: number;
  cardId: number;
  cardTitle: string;
  kind: EventKind;
  text: string;
}

/** What we remember about a card between polls. */
export interface Snap {
  title: string;
  columnId: number;
  due: string | null;
  blocked: boolean;
  commentsTotal: number;
  lastCommentAt: string | null;
  updated: string | null;
  rel: Relation;
}

export function snapOf(c: KaitenCard, rel: Relation): Snap {
  return {
    title: c.title,
    columnId: c.column_id,
    due: c.due_date ?? null,
    blocked: !!c.blocked,
    commentsTotal: c.comments_total ?? 0,
    lastCommentAt: c.comment_last_added_at ?? null,
    updated: c.updated ?? null,
    rel,
  };
}

/** Does the user want events of this kind for a card they relate to this way? */
export function wants(cfg: ActivityConfig, rel: Relation, kind: EventKind): boolean {
  if (!cfg.enabled) return false;
  if (kind === "mention") return cfg.roles.mentioned;
  const watchedByRole = (cfg.roles.responsible && rel.responsible) || (cfg.roles.owner && rel.owner);
  return watchedByRole && cfg.kinds[kind];
}

const dayFmt = new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "long" });
const timeFmt = new Intl.DateTimeFormat("ru-RU", { hour: "2-digit", minute: "2-digit" });

function dueText(c: KaitenCard): string {
  if (!c.due_date) return "";
  if (!c.due_date_time_present) {
    const [y, m, d] = c.due_date.slice(0, 10).split("-").map(Number);
    return dayFmt.format(new Date(y, m - 1, d));
  }
  const d = new Date(c.due_date);
  return `${dayFmt.format(d)}, ${timeFmt.format(d)}`;
}

export interface Change {
  kind: Exclude<EventKind, "mention" | "comment" | "done" | "assigned">;
  text: string;
}

/**
 * Field changes between two polls of a live card. Comments are handled
 * separately because they need a fetch. `byMe` = the card's last editor is the
 * user, in which case nothing is reported.
 */
export function fieldChanges(prev: Snap, c: KaitenCard, byMe: boolean): { changes: Change[]; commentsChanged: boolean } {
  const commentsChanged = (c.comments_total ?? 0) > prev.commentsTotal || ((c.comment_last_added_at ?? null) !== prev.lastCommentAt && !!c.comment_last_added_at);
  if (byMe) return { changes: [], commentsChanged };

  const changes: Change[] = [];
  if (c.column_id !== prev.columnId) {
    changes.push({ kind: "moved", text: c.column?.title ? `Перенесена в «${c.column.title}»` : "Перенесена в другую колонку" });
  }
  if ((c.due_date ?? null) !== prev.due) {
    changes.push({ kind: "due", text: c.due_date ? `${prev.due ? "Срок перенесён" : "Назначен срок"}: ${dueText(c)}` : "Срок снят" });
  }
  if (!!c.blocked !== prev.blocked) {
    changes.push({ kind: "blocked", text: c.blocked ? "Карточка заблокирована" : "Блокировка снята" });
  }
  if (!changes.length && !commentsChanged && (c.updated ?? null) !== prev.updated) {
    changes.push({ kind: "edited", text: c.title !== prev.title ? `Переименована: было «${prev.title}»` : "Карточка изменена" });
  }
  return { changes, commentsChanged };
}

/** Kaiten comments are Markdown or HTML; notifications need one plain line. */
export function plainText(text: string, max = 140): string {
  const plain = text
    .replace(/<[^>]+>/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[*_`>#]+/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return plain.length > max ? `${plain.slice(0, max - 1).trimEnd()}…` : plain;
}

/**
 * Is the user mentioned? Kaiten does not document its mention markup, so this
 * accepts "@username" in any casing, wherever it sits in Markdown or HTML.
 */
export function mentions(text: string, username: string): boolean {
  if (!username) return false;
  const escaped = username.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`@${escaped}(?![\\w.-]*\\w)`, "i").test(text);
}

/** New comments by other people since the previous poll, as events (at most `cap`, newest kept). */
export function commentEvents(
  comments: KaitenComment[],
  card: KaitenCard,
  rel: Relation,
  prevLastCommentAt: string | null,
  me: { id: number; username: string },
  cfg: ActivityConfig,
  now: number,
  cap = 3,
): ActivityEvent[] {
  const since = prevLastCommentAt ? Date.parse(prevLastCommentAt) : 0;
  const fresh = comments.filter((cm) => !cm.deleted && (cm.author?.id ?? cm.author_id) !== me.id && Date.parse(cm.created) > since);
  const out: ActivityEvent[] = [];
  for (const cm of fresh) {
    const mentioned = mentions(cm.text, me.username);
    const kind: EventKind = mentioned ? "mention" : "comment";
    // a mention is announced if either "mentions" or "comments" is wanted for this card
    if (!wants(cfg, rel, kind) && !(mentioned && wants(cfg, rel, "comment"))) continue;
    const author = cm.author?.full_name ?? "Комментарий";
    out.push({
      id: `c${cm.id}`,
      at: now,
      cardId: card.id,
      cardTitle: card.title,
      kind,
      text: `${mentioned ? "Вас упомянули. " : ""}${author}: ${plainText(cm.text)}`,
    });
  }
  return out.slice(-cap);
}

/** Which card sets must be fetched for the current settings. */
export function rolesKey(cfg: ActivityConfig): string {
  return [cfg.roles.responsible && "r", cfg.roles.owner && "o", cfg.roles.mentioned && "m"].filter(Boolean).join("");
}
