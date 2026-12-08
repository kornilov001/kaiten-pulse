import { ArrowLeft, AtSign, CalendarClock, Check, Lock, MessageSquare, MoveRight, Pencil, UserPlus } from "lucide-react";
import type { ActivityEvent, EventKind } from "../lib/activity";
import { agoRu } from "../lib/time";
import { IconButton } from "./CardList";

const ICON: Record<EventKind, typeof Check> = {
  mention: AtSign,
  comment: MessageSquare,
  moved: MoveRight,
  due: CalendarClock,
  done: Check,
  blocked: Lock,
  assigned: UserPlus,
  edited: Pencil,
};

/** Recent actions by other people on the user's cards, newest first. */
export function ActivityFeed({
  events,
  unread,
  onBack,
  onOpen,
  onOpenSettings,
}: {
  events: ActivityEvent[];
  /** how many at the top arrived since the list was last opened */
  unread: number;
  onBack: () => void;
  onOpen: (cardId: number) => void;
  onOpenSettings: () => void;
}) {
  return (
    <div className="flex flex-col h-full">
      <div className="flex items-center gap-1 px-2 pt-2">
        <IconButton label="Назад к списку" onClick={onBack}>
          <ArrowLeft className="size-4" />
        </IconButton>
        <h1 className="text-[14px] font-semibold">События</h1>
      </div>

      {events.length === 0 ? (
        <div className="px-4 py-8 text-[13px] text-muted">
          <p className="max-w-[36ch]">Здесь появятся действия других людей с вашими карточками: комментарии, упоминания, переносы, изменения срока.</p>
          <button onClick={onOpenSettings} className="mt-1 text-accent hover:underline">
            Выбрать, о чём сообщать
          </button>
        </div>
      ) : (
        <ul className="flex-1 overflow-y-auto scroll-quiet py-1">
          {events.map((e, i) => {
            const Icon = ICON[e.kind];
            const fresh = i < unread;
            return (
              <li key={e.id} className="mx-2">
                <button onClick={() => onOpen(e.cardId)} className="w-full text-left flex gap-2.5 px-2 py-2 rounded-lg hover:bg-hover">
                  <Icon aria-hidden className={`mt-0.5 size-4 shrink-0 ${e.kind === "mention" ? "text-accent" : "text-muted"}`} />
                  <span className="flex-1 min-w-0">
                    <span className={`block text-[12.5px] leading-snug line-clamp-3 ${fresh ? "text-ink font-medium" : "text-ink"}`}>{e.text}</span>
                    <span className="mt-0.5 flex gap-2 text-[11.5px] text-muted">
                      <span className="truncate">{e.cardTitle}</span>
                      <span className="shrink-0 text-faint">{agoRu(e.at)}</span>
                    </span>
                  </span>
                  {fresh && <span aria-label="Новое" className="mt-1.5 size-1.5 shrink-0 rounded-full bg-accent" />}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
