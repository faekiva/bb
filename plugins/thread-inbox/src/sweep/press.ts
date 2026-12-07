import { errorMessage } from "../errors.js";
import type { InboxStore, Item } from "../store/types.js";
import { actionableItems } from "./assess.js";
import { localDay, type ShelfState } from "./shelf.js";
import {
  descendantsFirst,
  type LiveThreads,
  type SweepThread,
  subtreeOf,
} from "./threads.js";
import {
  PressError,
  type ThreadPressInput,
  type ThreadPressOutput,
} from "./types.js";

export const NUDGE_FOOTER =
  "Check what's actually there first (origin/main, the cluster, open pull requests); if it's already done or moot, say so in one line and stop; if it needs the user, ask plainly and stop.";

const MAX_ITEM_CHARS = 200;

export interface PressDeps {
  store: Pick<InboxStore, "listItems" | "appendEvent">;
  threads: Pick<
    LiveThreads,
    "get" | "listOpen" | "archive" | "unarchive" | "send"
  >;
  shelf: Pick<
    ShelfState,
    | "shelved"
    | "recordShelved"
    | "recordUnshelved"
    | "keepShelved"
    | "forgetResurfacing"
  >;
  now?: () => Date;
  onUnshelved?: () => void;
  log?: { warn(message: string): void };
  changed?: () => void;
}

export interface ThreadPress {
  press(input: ThreadPressInput): Promise<ThreadPressOutput>;
}

function clamp(text: string): string {
  const flat = text.trim().replace(/\s+/gu, " ");
  return flat.length <= MAX_ITEM_CHARS
    ? flat
    : `${flat.slice(0, MAX_ITEM_CHARS - 1)}…`;
}

export function nudgeMessage(items: readonly Item[]): string {
  const open = actionableItems(items);
  const lines = ["The user pressed Nudge in the Inbox."];
  if (open.length > 0) {
    lines.push("Still open on this thread:");
    for (const item of open) lines.push(`- ${item.kind}: ${clamp(item.text)}`);
  }
  lines.push(NUDGE_FOOTER);
  return lines.join("\n");
}

export function createThreadPress(deps: PressDeps): ThreadPress {
  const now = deps.now ?? (() => new Date());
  const requireThread = async (threadId: string): Promise<SweepThread> => {
    const thread = await deps.threads.get(threadId);
    if (thread === null) {
      throw new PressError("thread-missing", `there is no thread ${threadId}`);
    }
    return thread;
  };

  const archiveSubtree = async (
    thread: SweepThread,
  ): Promise<string[]> => {
    const open = await deps.threads.listOpen();
    const ordered = descendantsFirst([
      thread,
      ...subtreeOf(thread.id, open),
    ]);
    const archived: string[] = [];
    for (const candidate of ordered) {
      const live = await deps.threads.get(candidate.id);
      if (live === null || live.archivedAt !== null) continue;
      try {
        await deps.threads.archive(candidate.id);
        archived.push(candidate.id);
      } catch (error: unknown) {
        deps.log?.warn(
          `thread-inbox could not archive ${candidate.id}: ${errorMessage(error)}`,
        );
      }
    }
    return archived;
  };

  return {
    async press(input) {
      const thread = await requireThread(input.threadId);
      const output: ThreadPressOutput = {
        threadId: thread.id,
        action: input.action,
        archivedThreadIds: [],
        unarchivedThreadIds: [],
        nudged: false,
        shelved: false,
        unshelved: false,
      };
      const titles = new Map([[thread.id, thread.title]]);

      switch (input.action) {
        case "nudge": {
          const items = await deps.store.listItems({
            threadId: thread.id,
            status: "open",
          });
          if (actionableItems(items).length === 0) {
            throw new PressError(
              "nothing-to-nudge",
              "there is nothing open on that thread to nudge",
            );
          }
          const sent = await deps.threads.send(thread.id, nudgeMessage(items));
          if (!sent) {
            deps.log?.warn(
              `thread-inbox could not deliver the nudge to ${thread.id}`,
            );
          } else {
            await deps.store.appendEvent({
              kind: "thread-nudged",
              threadId: thread.id,
              reason: "Nudged from the inbox",
            });
          }
          output.nudged = sent;
          break;
        }
        case "shelve": {
          output.shelved = await deps.shelf.recordShelved(thread.id, titles);
          break;
        }
        case "unshelve": {
          output.unshelved = await deps.shelf.recordUnshelved(thread.id);
          if (output.unshelved) deps.onUnshelved?.();
          break;
        }
        case "keep-shelved": {
          const shelved = await deps.shelf.shelved(titles);
          if (!shelved.has(thread.id)) {
            throw new PressError(
              "not-shelved",
              `${thread.id} is not shelved, so there is nothing to keep`,
            );
          }
          await deps.shelf.keepShelved(thread.id, localDay(now()));
          break;
        }
        case "archive": {
          if (thread.archivedAt !== null) {
            throw new PressError(
              "already-archived",
              `${thread.id} is already archived`,
            );
          }
          output.archivedThreadIds = await archiveSubtree(thread);
          await deps.shelf.forgetResurfacing(thread.id);
          break;
        }
        case "unarchive": {
          if (thread.archivedAt !== null) {
            await deps.threads.unarchive(thread.id);
            output.unarchivedThreadIds = [thread.id];
          }
          break;
        }
      }

      deps.changed?.();
      return output;
    },
  };
}
