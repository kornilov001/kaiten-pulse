import { useEffect, useMemo, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import { getCurrentUser, getMyCards, type KaitenCard } from "./kaiten";
import { bucketOf, sortByDue, type Bucket, BUCKET_ORDER } from "./time";
import { runReminders, type Settings } from "./settings";
import { journal, notify, setTrayStatus } from "./platform";

export interface Grouped {
  bucket: Bucket;
  cards: KaitenCard[];
}

export function useCards(settings: Settings, connected: boolean) {
  const user = useQuery({
    queryKey: ["user"],
    queryFn: getCurrentUser,
    enabled: connected,
    staleTime: Infinity,
  });

  const cards = useQuery({
    queryKey: ["cards", user.data?.id, settings.role, settings.spaceIds, settings.includeInQueue],
    queryFn: () =>
      getMyCards({
        userId: user.data!.id,
        role: settings.role,
        spaceIds: settings.spaceIds,
        includeInQueue: settings.includeInQueue,
      }),
    enabled: connected && !!user.data,
    refetchInterval: settings.pollMinutes * 60_000,
    refetchIntervalInBackground: true,
  });

  const groups = useMemo<Grouped[]>(() => {
    const now = new Date();
    const by = new Map<Bucket, KaitenCard[]>();
    for (const c of [...(cards.data ?? [])].sort(sortByDue)) {
      const b = bucketOf(c, now);
      if (b === "none" && !settings.showNoDue) continue;
      by.set(b, [...(by.get(b) ?? []), c]);
    }
    return BUCKET_ORDER.filter((b) => by.has(b)).map((b) => ({ bucket: b, cards: by.get(b)! }));
    // cards.dataUpdatedAt re-buckets on each refresh even if data is equal
  }, [cards.data, cards.dataUpdatedAt, settings.showNoDue]);

  useTrayStatus(groups, connected);
  useDeadlineNotifications(cards.data, settings);

  return { user, cards, groups };
}

function useTrayStatus(groups: Grouped[], connected: boolean) {
  useEffect(() => {
    const count = (b: Bucket) => groups.find((g) => g.bucket === b)?.cards.length ?? 0;
    const overdue = count("overdue");
    const today = count("today");
    if (!connected) {
      setTrayStatus(null, "Kaiten Pulse — не подключено");
      return;
    }
    const parts = [overdue && `просрочено: ${overdue}`, today && `сегодня: ${today}`].filter(Boolean);
    setTrayStatus(
      overdue + today > 0 ? String(overdue + today) : null,
      parts.length ? `Kaiten Pulse — ${parts.join(", ")}` : "Kaiten Pulse — срочного нет",
    );
  }, [groups, connected]);
}

/** Runs the reminder planner when cards refresh and once a minute in between. */
function useDeadlineNotifications(cards: KaitenCard[] | undefined, settings: Settings) {
  const latest = useRef({ cards, settings });
  latest.current = { cards, settings };

  useEffect(() => {
    const run = async () => {
      const { cards, settings } = latest.current;
      if (!cards) return;
      try {
        const send = await runReminders(cards, settings);
        for (const n of send) await notify(n.title, n.body, n.cardId);
        if (send.length) journal.info(`reminders shown: ${send.length}`);
      } catch (e) {
        journal.error("reminders failed", e);
      }
    };
    run();
    const t = setInterval(run, 60_000);
    return () => clearInterval(t);
  }, [cards, settings.notify, settings.notifyCount, settings.digest, settings.digestTime]);
}
