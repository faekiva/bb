import { errorMessage } from "../errors.js";
import type { NewBlocker } from "../extraction/blocking.js";
import type { NotificationLog, PushNotifier } from "./types.js";

export interface BlockerDeliveryDeps {
  notify: PushNotifier | undefined;
  log: NotificationLog;
}

export interface BlockerDeliveryResult {
  notified: number;
  notifyFailed: number;
  awaitingVerification: NewBlocker[];
}

export interface NotifyTarget {
  id: string;
  title: string | null;
}

export function awaitsVerification(
  blocker: Pick<NewBlocker, "premise">,
): boolean {
  return (blocker.premise ?? "").trim() !== "";
}

export async function notifyBlockers(
  deps: BlockerDeliveryDeps,
  thread: NotifyTarget,
  blockers: readonly NewBlocker[],
): Promise<BlockerDeliveryResult> {
  const result: BlockerDeliveryResult = {
    notified: 0,
    notifyFailed: 0,
    awaitingVerification: [],
  };
  const notify = deps.notify;
  if (notify === undefined) return result;

  for (const blocker of blockers) {
    if (awaitsVerification(blocker)) {
      result.awaitingVerification.push(blocker);
      continue;
    }
    try {
      await notify.notify({ ...blocker, threadTitle: thread.title });
      result.notified += 1;
    } catch (error: unknown) {
      result.notifyFailed += 1;
      deps.log.warn(
        `push notification for a blocking ${blocker.kind} (${blocker.itemId}) on ${blocker.threadId} failed: ${errorMessage(error)}`,
      );
    }
  }

  return result;
}
