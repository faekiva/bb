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
}

export interface NotifyTarget {
  id: string;
  title: string | null;
}

export async function notifyBlockers(
  deps: BlockerDeliveryDeps,
  thread: NotifyTarget,
  blockers: readonly NewBlocker[],
): Promise<BlockerDeliveryResult> {
  const result: BlockerDeliveryResult = { notified: 0, notifyFailed: 0 };
  const notify = deps.notify;
  if (notify === undefined) return result;

  for (const blocker of blockers) {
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
