import { describe, expect, it } from "vitest";
import type { KaitenCard, KaitenComment } from "./kaiten";
import { commentEvents, DEFAULT_ACTIVITY, fieldChanges, mentions, plainText, rolesKey, snapOf, wants, type ActivityConfig, type Relation } from "./activity";

const RESP: Relation = { responsible: true, owner: false, member: true };
const OWNER: Relation = { responsible: false, owner: true, member: false };
const MEMBER: Relation = { responsible: false, owner: false, member: true };
const me = { id: 7, username: "ivan.petrov" };

const card = (over: Partial<KaitenCard> = {}): KaitenCard =>
  ({ id: 1, title: "Card", due_date: "2026-12-10T00:00:00.000Z", due_date_time_present: false, state: 2, condition: 1, board_id: 1, column_id: 10, column: { id: 10, title: "В работе" }, comments_total: 2, comment_last_added_at: "2026-12-01T10:00:00.000Z", updated: "2026-12-01T10:00:00.000Z", updater_id: 9, ...over }) as KaitenCard;
const comment = (id: number, text: string, created: string, authorId = 9): KaitenComment =>
  ({ id, text, created, author: { id: authorId, full_name: authorId === 7 ? "Иван Петров" : "Мария Ким" } }) as KaitenComment;
const cfg = (over: Partial<ActivityConfig> = {}): ActivityConfig => ({ ...DEFAULT_ACTIVITY, ...over });

describe("fieldChanges", () => {
  const prev = snapOf(card(), RESP);

  it("reports nothing when the card is the same", () => {
    expect(fieldChanges(prev, card(), false)).toEqual({ changes: [], commentsChanged: false });
  });

  it("reports a move, a new deadline and a block as separate changes", () => {
    const next = card({ column_id: 11, column: { id: 11, title: "На согласовании" }, due_date: "2026-12-15T00:00:00.000Z", blocked: true, updated: "x" });
    expect(fieldChanges(prev, next, false).changes.map((c) => [c.kind, c.text])).toEqual([
      ["moved", "Перенесена в «На согласовании»"],
      ["due", "Срок перенесён: 15 декабря"],
      ["blocked", "Карточка заблокирована"],
    ]);
  });

  it("says when a deadline was removed or set for the first time", () => {
    expect(fieldChanges(prev, card({ due_date: null }), false).changes[0].text).toBe("Срок снят");
    const noDue = snapOf(card({ due_date: null }), RESP);
    expect(fieldChanges(noDue, card(), false).changes[0].text).toBe("Назначен срок: 10 декабря");
  });

  it("stays silent about the user's own edits, but still notices new comments", () => {
    const next = card({ column_id: 11, comments_total: 3, comment_last_added_at: "2026-12-02T10:00:00.000Z" });
    expect(fieldChanges(prev, next, true)).toEqual({ changes: [], commentsChanged: true });
  });

  it("falls back to 'edited' only when nothing more specific changed", () => {
    expect(fieldChanges(prev, card({ updated: "2026-12-02T00:00:00.000Z" }), false).changes.map((c) => c.kind)).toEqual(["edited"]);
    expect(fieldChanges(prev, card({ updated: "x", title: "New" }), false).changes[0].text).toBe("Переименована: было «Card»");
    // a new comment also bumps `updated`; that is not an "edit"
    expect(fieldChanges(prev, card({ updated: "x", comments_total: 3 }), false).changes).toEqual([]);
  });
});

describe("wants", () => {
  it("follows role and kind switches", () => {
    expect(wants(cfg(), RESP, "moved")).toBe(true);
    expect(wants(cfg(), OWNER, "moved")).toBe(true);
    expect(wants(cfg(), RESP, "edited")).toBe(false); // off by default
    expect(wants(cfg({ roles: { responsible: false, owner: true, mentioned: true } }), RESP, "moved")).toBe(false);
    expect(wants(cfg({ enabled: false }), RESP, "moved")).toBe(false);
  });

  it("cards where the user is only a participant produce mentions and nothing else", () => {
    expect(wants(cfg(), MEMBER, "comment")).toBe(false);
    expect(wants(cfg(), MEMBER, "moved")).toBe(false);
    expect(wants(cfg(), MEMBER, "mention")).toBe(true);
  });

  it("names the card sets to fetch", () => {
    expect(rolesKey(cfg())).toBe("rom");
    expect(rolesKey(cfg({ roles: { responsible: true, owner: false, mentioned: false } }))).toBe("r");
  });
});

describe("mentions", () => {
  it("finds @username in Markdown and HTML, ignoring case", () => {
    expect(mentions("@ivan.petrov посмотри", "ivan.petrov")).toBe(true);
    expect(mentions("Коллеги, @Ivan.Petrov, срочно", "ivan.petrov")).toBe(true);
    expect(mentions('<p><span class="mention">@ivan.petrov</span> ок?</p>', "ivan.petrov")).toBe(true);
    expect(mentions("см. @ivan.petrov.", "ivan.petrov")).toBe(true);
  });

  it("does not confuse similar usernames or plain text", () => {
    expect(mentions("@ivan.petrova посмотри", "ivan.petrov")).toBe(false);
    expect(mentions("@ivan посмотри", "ivan.petrov")).toBe(false);
    expect(mentions("ivan.petrov посмотри", "ivan.petrov")).toBe(false);
    expect(mentions("что угодно", "")).toBe(false);
  });
});

describe("commentEvents", () => {
  const since = "2026-12-01T10:00:00.000Z";
  const comments = [
    comment(1, "старый", "2026-12-01T09:00:00.000Z"),
    comment(2, "мой собственный", "2026-12-01T11:00:00.000Z", 7),
    comment(3, "**Готово**, проверь [отчёт](https://x.y)", "2026-12-01T12:00:00.000Z"),
    comment(4, "@ivan.petrov нужен ответ до вечера", "2026-12-01T13:00:00.000Z"),
  ];

  it("announces only new comments by other people; a mention is marked as such", () => {
    const ev = commentEvents(comments, card(), RESP, since, me, cfg(), 1000);
    expect(ev.map((e) => [e.id, e.kind, e.text])).toEqual([
      ["c3", "comment", "Мария Ким: Готово, проверь отчёт"],
      ["c4", "mention", "Вас упомянули. Мария Ким: @ivan.petrov нужен ответ до вечера"],
    ]);
  });

  it("a participant-only card yields just the mention", () => {
    expect(commentEvents(comments, card(), MEMBER, since, me, cfg(), 1000).map((e) => e.id)).toEqual(["c4"]);
  });

  it("with mentions switched off a mention still arrives as a comment on a watched card", () => {
    const noMentions = cfg({ roles: { responsible: true, owner: true, mentioned: false } });
    expect(commentEvents(comments, card(), RESP, since, me, noMentions, 1000).map((e) => e.id)).toEqual(["c3", "c4"]);
    expect(commentEvents(comments, card(), MEMBER, since, me, noMentions, 1000)).toEqual([]);
  });

  it("keeps the newest few when a thread explodes", () => {
    const many = Array.from({ length: 8 }, (_, i) => comment(10 + i, `n${i}`, `2026-12-02T10:0${i}:00.000Z`));
    expect(commentEvents(many, card(), RESP, since, me, cfg(), 1000).map((e) => e.id)).toEqual(["c15", "c16", "c17"]);
  });
});

describe("plainText", () => {
  it("strips markup and shortens", () => {
    expect(plainText("<p>Привет,&nbsp;<b>мир</b></p>")).toBe("Привет, мир");
    expect(plainText("a".repeat(200)).length).toBe(140);
  });
});
