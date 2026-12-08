import { errorMessage } from "../errors.js";
import type { InboxStore, Item } from "../store/types.js";

export interface ArchiveDeps {
  store: InboxStore;
  log?: { warn(message: string): void };
}

export interface ArchivedThread {
  id: string;
  title?: string | null;
}

export type ArchivedProbe = (threadId: string) => Promise<boolean>;

export async function closeOpenItems(
  deps: ArchiveDeps,
  threadId: string,
): Promise<number> {
  const open = await deps.store.listItems({ threadId });
  let closed = 0;

  for (const item of open) {
    try {
      await deps.store.closeItem(item.id, {
        how: "archived",
        evidence: "thread archived",
      });
      closed += 1;
    } catch (error: unknown) {
      deps.log?.warn(
        `archiving ${threadId}: could not close item ${item.id}: ${errorMessage(error)}`,
      );
    }
  }
  return closed;
}

export async function closeItemsForArchivedThread(
  deps: ArchiveDeps,
  thread: ArchivedThread,
): Promise<number> {
  const closed = await closeOpenItems(deps, thread.id);

  await deps.store.appendEvent({
    kind: "thread-archived",
    threadId: thread.id,
    reason:
      closed === 0
        ? "thread archived"
        : `thread archived, closing ${closed} open item${closed === 1 ? "" : "s"}`,
  });
  return closed;
}

export async function reopenItemsForUnarchivedThread(
  deps: ArchiveDeps,
  thread: ArchivedThread,
): Promise<number> {
  const closed = await deps.store.listItems({
    threadId: thread.id,
    status: "closed",
  });
  const archivedHere = closed.filter(
    (item: Item) => item.closure?.how === "archived",
  );
  let reopened = 0;

  for (const item of archivedHere) {
    try {
      await deps.store.reopenItem(item.id, "thread unarchived");
      reopened += 1;
    } catch (error: unknown) {
      deps.log?.warn(
        `unarchiving ${thread.id}: could not reopen item ${item.id}: ${errorMessage(error)}`,
      );
    }
  }

  await deps.store.appendEvent({
    kind: "thread-unarchived",
    threadId: thread.id,
    reason:
      reopened === 0
        ? "thread unarchived"
        : `thread unarchived, reopening ${reopened} item${reopened === 1 ? "" : "s"}`,
  });
  return reopened;
}
