import type { ChangelogEvent, InboxStore } from "../store/types.js";
import type {
  ShelfAsk,
  ShelfResurfacing,
  StoredSweepState,
} from "./types.js";

export const RESURFACE_WEEKDAY = 2;
export const SHELF_ASK_TEXT = "still want this?";

export interface ShelvedThread {
  threadId: string;
  title: string;
  shelvedAt: string;
}

export interface ShelfState {
  shelved(
    titles: ReadonlyMap<string, string>,
  ): Promise<ReadonlyMap<string, ShelvedThread>>;
  recordShelved(
    threadId: string,
    titles: ReadonlyMap<string, string>,
  ): Promise<boolean>;
  recordUnshelved(threadId: string): Promise<boolean>;
  keepShelved(threadId: string, day: string): Promise<void>;
  forgetResurfacing(threadId: string): Promise<void>;
  read(): Promise<StoredSweepState>;
  write(next: StoredSweepState): Promise<void>;
}

export interface ShelfStoreDeps {
  store: Pick<InboxStore, "listEvents" | "appendEvent">;
  state: {
    read(): Promise<StoredSweepState>;
    write(next: StoredSweepState): Promise<void>;
  };
}

export function shelvedThreadsOf(
  events: readonly ChangelogEvent[],
  titles: ReadonlyMap<string, string>,
): Map<string, ShelvedThread> {
  const newest = new Map<string, ChangelogEvent>();
  for (const event of events) {
    if (event.kind !== "thread-shelved" && event.kind !== "thread-unshelved") {
      continue;
    }
    const seen = newest.get(event.threadId);
    if (seen === undefined || event.seq > seen.seq) {
      newest.set(event.threadId, event);
    }
  }
  const shelved = new Map<string, ShelvedThread>();
  for (const [threadId, event] of newest) {
    if (event.kind !== "thread-shelved") continue;
    shelved.set(threadId, {
      threadId,
      title: titles.get(threadId) ?? threadId,
      shelvedAt: event.at,
    });
  }
  return shelved;
}

export function localDay(at: Date): string {
  const year = at.getFullYear();
  const month = String(at.getMonth() + 1).padStart(2, "0");
  const day = String(at.getDate()).padStart(2, "0");
  return `${String(year)}-${month}-${day}`;
}

export function isResurfaceDay(at: Date): boolean {
  return at.getDay() === RESURFACE_WEEKDAY;
}

export function shelfAsk(): ShelfAsk {
  return {
    text: SHELF_ASK_TEXT,
    actions: [
      {
        action: "keep-shelved",
        label: "Keep shelved",
        hint: "Leave it parked; it asks again next Tuesday.",
      },
      {
        action: "unshelve",
        label: "Unshelve",
        hint: "Put it back in the Inbox now.",
      },
      {
        action: "archive",
        label: "Archive",
        hint: "Archive the thread and every thread under it.",
      },
    ],
  };
}

export interface DueInput {
  now: Date;
  shelved: ReadonlyMap<string, ShelvedThread>;
  resurfacing: readonly ShelfResurfacing[];
  resurfacedOn: Readonly<Record<string, string>>;
}

export interface DueResult {
  resurfacing: ShelfResurfacing[];
  resurfacedOn: Record<string, string>;
  added: number;
}

export function dueResurfacings({
  now,
  shelved,
  resurfacing,
  resurfacedOn,
}: DueInput): DueResult {
  const next = resurfacing.filter((entry) => shelved.has(entry.threadId));
  const nextResurfacedOn: Record<string, string> = {};
  for (const [threadId, day] of Object.entries(resurfacedOn)) {
    if (shelved.has(threadId)) nextResurfacedOn[threadId] = day;
  }

  if (!isResurfaceDay(now)) {
    return { resurfacing: next, resurfacedOn: nextResurfacedOn, added: 0 };
  }

  const today = localDay(now);
  const known = new Set(next.map((entry) => entry.threadId));
  let added = 0;
  for (const thread of shelved.values()) {
    if (known.has(thread.threadId)) continue;
    if (nextResurfacedOn[thread.threadId] === today) continue;
    next.push({
      threadId: thread.threadId,
      title: thread.title,
      shelvedAt: thread.shelvedAt,
      ask: shelfAsk(),
    });
    nextResurfacedOn[thread.threadId] = today;
    added += 1;
  }
  return { resurfacing: next, resurfacedOn: nextResurfacedOn, added };
}

function withoutResurfacing(
  state: StoredSweepState,
  threadId: string,
): StoredSweepState {
  const resurfacedOn = { ...state.resurfacedOn };
  delete resurfacedOn[threadId];
  return {
    ...state,
    resurfacing: state.resurfacing.filter(
      (entry) => entry.threadId !== threadId,
    ),
    resurfacedOn,
  };
}

export function createShelfState(deps: ShelfStoreDeps): ShelfState {
  const shelvedWith = async (
    titles: ReadonlyMap<string, string>,
  ): Promise<ReadonlyMap<string, ShelvedThread>> => {
    const events = await deps.store.listEvents({
      kinds: ["thread-shelved", "thread-unshelved"],
    });
    return shelvedThreadsOf(events, titles);
  };

  return {
    shelved: shelvedWith,

    async recordShelved(threadId, titles) {
      const current = await shelvedWith(titles);
      if (current.has(threadId)) return false;
      await deps.store.appendEvent({
        kind: "thread-shelved",
        threadId,
        reason: "shelved from the inbox",
      });
      await deps.state.write(withoutResurfacing(await deps.state.read(), threadId));
      return true;
    },

    async recordUnshelved(threadId) {
      const current = await shelvedWith(new Map());
      if (!current.has(threadId)) return false;
      await deps.store.appendEvent({
        kind: "thread-unshelved",
        threadId,
        reason: "unshelved from the inbox",
      });
      await deps.state.write(withoutResurfacing(await deps.state.read(), threadId));
      return true;
    },

    async forgetResurfacing(threadId) {
      await deps.state.write(withoutResurfacing(await deps.state.read(), threadId));
    },

    async keepShelved(threadId, day) {
      const state = await deps.state.read();
      await deps.state.write({
        ...withoutResurfacing(state, threadId),
        resurfacedOn: { ...state.resurfacedOn, [threadId]: day },
      });
    },

    read: () => deps.state.read(),
    write: (next) => deps.state.write(next),
  };
}
