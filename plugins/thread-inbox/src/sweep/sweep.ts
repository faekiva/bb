import { errorMessage } from "../errors.js";
import type { InboxStore, Item } from "../store/types.js";
import {
  holdOfContent,
  holdOfThread,
  plainHoldReason,
  type OpenDescendant,
} from "./assess.js";
import type { SweepFactsSource, WorkspaceReader } from "./facts.js";
import type { WorkspaceState } from "./host-contract.js";
import type { HeldReasonWriter } from "./held.js";
import type { HeldPromptThread } from "./prompts.js";
import { dueResurfacings, type ShelfState } from "./shelf.js";
import { closeStaleThreadItems, type StaleJudge } from "./stale.js";
import {
  descendantsFirst,
  type LiveThreads,
  type SweepThread,
  subtreeOf,
} from "./threads.js";
import type {
  HeldThread,
  Hold,
  ShelfResurfacing,
} from "./types.js";

export interface SweepDeps {
  store: Pick<InboxStore, "listItems" | "closeItem">;
  live: LiveThreads;
  shelf: ShelfState;
  facts: SweepFactsSource;
  workspace: Pick<WorkspaceReader, "state">;
  stale: StaleJudge;
  held: HeldReasonWriter;
  now?: () => Date;
  staleAfterMs?: number;
  log?: { warn(message: string): void };
  changed?: () => void;
}

export interface SweepReport {
  ranAt: string;
  threads: number;
  shelvedSkipped: number;
  staleConsidered: number;
  staleClosed: number;
  archived: string[];
  held: HeldThread[];
  resurfaced: ShelfResurfacing[];
}

export interface AssessDeps {
  live: Pick<LiveThreads, "interactions" | "lastReply">;
  workspace: Pick<WorkspaceReader, "state">;
}

export type Assessment =
  | { kind: "held"; hold: Hold; content: boolean }
  | {
      kind: "free";
      workspace: WorkspaceState | null;
      lastReply: string | null;
      interactions: number;
    };

export async function assessThread(
  deps: AssessDeps,
  thread: SweepThread,
  openItems: readonly Item[],
  openDescendants: readonly SweepThread[],
): Promise<Assessment> {
  const openDescendantItems: OpenDescendant[] = openDescendants.map(
    (child) => ({ threadId: child.id, title: child.title }),
  );
  const staticHold = holdOfThread({
    thread,
    openItems,
    openDescendants: openDescendantItems,
  });
  if (staticHold !== null && staticHold.code !== "not-extracted") {
    return {
      kind: "held",
      hold: staticHold,
      content: staticHold.code === "open-descendants",
    };
  }
  const interactions = await deps.live.interactions(thread.id);
  const workspace = await deps.workspace.state(thread.id);
  const lastReply = await deps.live.lastReply(thread.id);
  const contentHold = holdOfContent({ workspace, lastReply, interactions });
  if (contentHold !== null) {
    return { kind: "held", hold: contentHold, content: true };
  }
  if (staticHold !== null) {
    return { kind: "held", hold: staticHold, content: false };
  }
  return { kind: "free", workspace, lastReply, interactions };
}

export interface Sweep {
  run(): Promise<SweepReport>;
  refreshHeld(threadIds?: readonly string[] | null): Promise<HeldThread[]>;
}

function groupByThread(
  items: readonly Item[],
): Map<string, Item[]> {
  const byThread = new Map<string, Item[]>();
  for (const item of items) {
    const found = byThread.get(item.threadId);
    if (found === undefined) {
      byThread.set(item.threadId, [item]);
      continue;
    }
    found.push(item);
  }
  return byThread;
}

function descendantsOf(
  thread: SweepThread,
  open: readonly SweepThread[],
): OpenDescendant[] {
  return subtreeOf(thread.id, open).map((child) => ({
    threadId: child.id,
    title: child.title,
  }));
}

export function createSweep(deps: SweepDeps): Sweep {
  const now = deps.now ?? (() => new Date());

  return {
    async run() {
      const at = now();
      const ranAt = at.toISOString();
      const open = await deps.live.listOpen();
      const titles = new Map(open.map((thread) => [thread.id, thread.title]));
      const shelved = await deps.shelf.shelved(titles);

      let items = groupByThread(
        await deps.store.listItems({ status: "open" }),
      );

      let staleConsidered = 0;
      let staleClosed = 0;
      let shelvedSkipped = 0;

      for (const thread of open) {
        if (shelved.has(thread.id)) {
          shelvedSkipped += 1;
          continue;
        }
        const outcome = await closeStaleThreadItems(
          {
            store: deps.store,
            facts: deps.facts,
            judge: deps.stale,
            now: () => at,
            ...(deps.staleAfterMs === undefined
              ? {}
              : { staleAfterMs: deps.staleAfterMs }),
            ...(deps.log === undefined ? {} : { log: deps.log }),
          },
          {
            thread,
            items: items.get(thread.id) ?? [],
            descendants: descendantsOf(thread, open),
            descendantItems: items,
          },
        );
        staleConsidered += outcome.considered;
        staleClosed += outcome.closed;
      }

      if (staleClosed > 0) {
        items = groupByThread(await deps.store.listItems({ status: "open" }));
      }

      const archived = new Set<string>();
      const holds = new Map<string, Hold>();
      const contentHolds = new Set<string>();

      for (const thread of descendantsFirst(open)) {
        if (shelved.has(thread.id)) continue;
        if (archived.has(thread.id)) continue;
        const own = items.get(thread.id) ?? [];
        const openDescendants = subtreeOf(thread.id, open).filter(
          (child) => !archived.has(child.id),
        );

        const assessment = await assessThread(
          { live: deps.live, workspace: deps.workspace },
          thread,
          own,
          openDescendants,
        );
        if (assessment.kind === "held") {
          holds.set(thread.id, assessment.hold);
          if (assessment.content) contentHolds.add(thread.id);
          continue;
        }
        const { workspace, lastReply, interactions } = assessment;

        const liveThread = await deps.live.get(thread.id);
        if (liveThread === null) continue;
        const rechecked = holdOfThread({
          thread: liveThread,
          openItems: own,
          openDescendants: openDescendants.map((child) => ({
            threadId: child.id,
            title: child.title,
          })),
        });
        if (rechecked !== null) {
          holds.set(thread.id, rechecked);
          continue;
        }
        const recheckedContent = holdOfContent({
          workspace,
          lastReply,
          interactions: await deps.live.interactions(thread.id),
        });
        if (recheckedContent !== null) {
          holds.set(thread.id, recheckedContent);
          contentHolds.add(thread.id);
          continue;
        }

        try {
          await deps.live.archive(thread.id);
          archived.add(thread.id);
        } catch (error: unknown) {
          deps.log?.warn(
            `thread-inbox could not archive the finished thread ${thread.id}: ${errorMessage(error)}`,
          );
        }
      }

      const held = await describeHeld(
        {
          facts: deps.facts,
          live: deps.live,
          held: deps.held,
          ...(deps.log === undefined ? {} : { log: deps.log }),
        },
        holds,
        contentHolds,
        open,
        items,
        at,
      );

      const state = await deps.shelf.read();
      const due = dueResurfacings({
        now: at,
        shelved,
        resurfacing: state.resurfacing,
        resurfacedOn: state.resurfacedOn,
      });
      await deps.shelf.write({
        ranAt,
        held,
        resurfacing: due.resurfacing,
        resurfacedOn: due.resurfacedOn,
      });

      deps.changed?.();

      return {
        ranAt,
        threads: open.length,
        shelvedSkipped,
        staleConsidered,
        staleClosed,
        archived: [...archived],
        held,
        resurfaced: due.resurfacing,
      };
    },

    async refreshHeld(threadIds) {
      const state = await deps.shelf.read();
      if (state.held.length === 0) return state.held;
      const wanted =
        threadIds === undefined || threadIds === null
          ? null
          : new Set(threadIds);
      if (
        wanted !== null &&
        !state.held.some((entry) => wanted.has(entry.threadId))
      ) {
        return state.held;
      }
      const at = now();
      const open = await deps.live.listOpen();
      const byId = new Map(open.map((thread) => [thread.id, thread]));
      const items = groupByThread(
        await deps.store.listItems({ status: "open" }),
      );
      const shelved = await deps.shelf.shelved(
        new Map(open.map((thread) => [thread.id, thread.title])),
      );
      const held: HeldThread[] = [];
      let changed = false;
      for (const entry of state.held) {
        if (wanted !== null && !wanted.has(entry.threadId)) {
          held.push(entry);
          continue;
        }
        const thread = byId.get(entry.threadId);
        if (thread === undefined || shelved.has(thread.id)) {
          changed = true;
          continue;
        }
        const assessment = await assessThread(
          { live: deps.live, workspace: deps.workspace },
          thread,
          items.get(thread.id) ?? [],
          subtreeOf(thread.id, open),
        );
        if (assessment.kind === "free") {
          changed = true;
          continue;
        }
        const hold = assessment.hold;
        if (hold.code === entry.code && hold.detail === entry.detail) {
          held.push(entry);
          continue;
        }
        changed = true;
        held.push({
          threadId: thread.id,
          title: thread.title,
          code: hold.code,
          detail: hold.detail,
          reason: plainHoldReason(hold),
          at: at.toISOString(),
        });
      }
      if (changed) {
        await deps.shelf.write({ ...state, held });
        deps.changed?.();
      }
      return held;
    },
  };
}

interface DescribeDeps {
  facts: SweepFactsSource;
  live: Pick<LiveThreads, "lastReply">;
  held: HeldReasonWriter;
  log?: { warn(message: string): void };
}

async function describeHeld(
  deps: DescribeDeps,
  holds: ReadonlyMap<string, Hold>,
  contentHolds: ReadonlySet<string>,
  open: readonly SweepThread[],
  items: ReadonlyMap<string, readonly Item[]>,
  at: Date,
): Promise<HeldThread[]> {
  if (holds.size === 0) return [];
  const byId = new Map(open.map((thread) => [thread.id, thread]));
  const prompts: HeldPromptThread[] = [];
  const ordered: { thread: SweepThread; hold: Hold }[] = [];

  for (const [threadId, hold] of holds) {
    const thread = byId.get(threadId);
    if (thread === undefined) continue;
    ordered.push({ thread, hold });
    if (!contentHolds.has(threadId)) continue;
    const facts = await deps.facts.gather(
      {
        thread,
        items: items.get(threadId) ?? [],
        descendants: descendantsOf(thread, open),
        descendantItems: items,
      },
      { search: false },
    );
    prompts.push({
      threadId,
      title: thread.title,
      hold,
      lastReply: await deps.live.lastReply(threadId),
      facts,
    });
  }

  const reasons = await deps.held.reasons(prompts);

  return ordered.map(({ thread, hold }) => ({
    threadId: thread.id,
    title: thread.title,
    code: hold.code,
    detail: hold.detail,
    reason: reasons.get(thread.id) ?? plainHoldReason(hold),
    at: at.toISOString(),
  }));
}
