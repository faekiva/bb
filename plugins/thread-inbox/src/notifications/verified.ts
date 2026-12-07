import { errorMessage } from "../errors.js";
import {
  type BlockingItemKind,
  isBlockingItemKind,
  type NewBlocker,
} from "../extraction/blocking.js";
import type { InboxStore, Item } from "../store/types.js";
import { awaitsVerification } from "./deliver.js";
import type { NotificationLog, PushNotifier } from "./types.js";

export interface VerifiedPushDeps {
  store: InboxStore;
  notify: PushNotifier | undefined;
  log: NotificationLog;
  threadTitle?: (threadId: string) => Promise<string | null>;
  shelved?: () => Promise<ReadonlySet<string>>;
}

export type VerifiedPushOutcome = "pushed" | "failed" | "skipped";

export interface VerifiedPushReport {
  pushed: number;
  failed: number;
}

export interface VerifiedPushes {
  push(itemId: string): Promise<VerifiedPushOutcome>;
  flush(): Promise<VerifiedPushReport>;
}

function isPushDue(item: Item): boolean {
  return (
    item.status === "open" &&
    item.notifyPending &&
    item.verification === "verified" &&
    item.blocking &&
    isBlockingItemKind(item.kind) &&
    awaitsVerification(item)
  );
}

export async function markAwaitingVerification(
  deps: { store: InboxStore; log: NotificationLog },
  blockers: readonly NewBlocker[],
): Promise<void> {
  for (const blocker of blockers) {
    try {
      await deps.store.updateItem(blocker.itemId, { notifyPending: true });
    } catch (error: unknown) {
      deps.log.warn(
        `could not hold the push for a blocking ${blocker.kind} (${blocker.itemId}) on ${blocker.threadId} until its premise is checked: ${errorMessage(error)}`,
      );
    }
  }
}

export function createVerifiedPushes(deps: VerifiedPushDeps): VerifiedPushes {
  const inFlight = new Set<string>();

  const parked = async (threadId: string): Promise<boolean> => {
    if (deps.shelved === undefined) return false;
    try {
      return (await deps.shelved()).has(threadId);
    } catch (error: unknown) {
      deps.log.warn(
        `could not read which threads are shelved for a held push: ${errorMessage(error)}`,
      );
      return false;
    }
  };

  const deliver = async (itemId: string): Promise<VerifiedPushOutcome> => {
    const notify = deps.notify;
    if (notify === undefined) return "skipped";
    if (inFlight.has(itemId)) return "skipped";

    inFlight.add(itemId);
    try {
      const item = await deps.store.getItem(itemId);
      if (item === undefined || !isPushDue(item)) return "skipped";
      if (await parked(item.threadId)) return "skipped";
      const { kind } = item;
      if (!isBlockingItemKind(kind)) return "skipped";

      const delivered = await send(deps, notify, item, kind);
      if (!delivered) return "failed";

      await markSent(deps, item);
      return "pushed";
    } finally {
      inFlight.delete(itemId);
    }
  };

  return {
    push: (itemId) => deliver(itemId),
    async flush() {
      const report: VerifiedPushReport = { pushed: 0, failed: 0 };
      if (deps.notify === undefined) return report;
      const open = await deps.store.listItems({ status: "open" });
      const shelved =
        deps.shelved === undefined
          ? null
          : await deps.shelved().catch(() => null);
      for (const item of open.filter(isPushDue)) {
        if (shelved !== null && shelved.has(item.threadId)) continue;
        const outcome = await deliver(item.id);
        if (outcome === "pushed") report.pushed += 1;
        else if (outcome === "failed") report.failed += 1;
      }
      return report;
    },
  };
}

async function send(
  deps: VerifiedPushDeps,
  notify: PushNotifier,
  item: Item,
  kind: BlockingItemKind,
): Promise<boolean> {
  try {
    await notify.notify({
      itemId: item.id,
      threadId: item.threadId,
      kind,
      text: item.text,
      threadTitle: await resolveThreadTitle(deps, item.threadId),
    });
    return true;
  } catch (error: unknown) {
    deps.log.warn(
      `push notification for a blocking ${kind} (${item.id}) on ${item.threadId} failed: ${errorMessage(error)}`,
    );
    return false;
  }
}

async function markSent(deps: VerifiedPushDeps, item: Item): Promise<void> {
  try {
    await deps.store.updateItem(item.id, { notifyPending: false });
  } catch (error: unknown) {
    deps.log.warn(
      `the push for ${item.id} on ${item.threadId} was delivered but could not be recorded as sent: ${errorMessage(error)}`,
    );
  }
}

async function resolveThreadTitle(
  deps: VerifiedPushDeps,
  threadId: string,
): Promise<string | null> {
  if (deps.threadTitle === undefined) return null;
  try {
    return await deps.threadTitle(threadId);
  } catch (error: unknown) {
    deps.log.warn(
      `could not read the title of ${threadId} for its push: ${errorMessage(error)}`,
    );
    return null;
  }
}
