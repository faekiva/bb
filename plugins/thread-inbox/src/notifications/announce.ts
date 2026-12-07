import type { NewBlocker } from "../extraction/blocking.js";
import type { InboxStore } from "../store/types.js";
import { type BlockerDeliveryResult, notifyBlockers } from "./deliver.js";
import type { NotificationLog, PushNotifier } from "./types.js";
import { markAwaitingVerification } from "./verified.js";

export interface BlockerAnnounceDeps {
  store: InboxStore;
  notify: PushNotifier | undefined;
  log: NotificationLog;
}

export interface BlockerTarget {
  id: string;
  title: string | null;
}

export async function announceBlockers(
  deps: BlockerAnnounceDeps,
  thread: BlockerTarget,
  blockers: readonly NewBlocker[],
): Promise<BlockerDeliveryResult> {
  const delivery = await notifyBlockers(
    { notify: deps.notify, log: deps.log },
    thread,
    blockers,
  );
  await markAwaitingVerification(
    { store: deps.store, log: deps.log },
    delivery.awaitingVerification,
  );
  return delivery;
}
