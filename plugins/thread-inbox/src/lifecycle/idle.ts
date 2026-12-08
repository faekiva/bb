import { errorMessage } from "../errors.js";
import {
  type ExtractionDeps,
  type ExtractionOutcome,
  extractThreadItems,
} from "../extraction/extract.js";
import { announceBlockers } from "../notifications/announce.js";
import type { BlockerDeliveryResult } from "../notifications/deliver.js";
import type { PushNotifier } from "../notifications/types.js";
import type { NewBlocker } from "../extraction/blocking.js";
import type { PickerOutcome, PickerSync } from "../pending/sync.js";

export interface IdleThread {
  id: string;
  projectId: string;
  title?: string | null;
  visibility: "visible" | "hidden";
  originPluginId: string | null;
  archivedAt: number | null;
}

export interface IdleEvent {
  thread: IdleThread;
  lastAssistantText: string | null;
}

export interface VerificationLauncher {
  start(): void;
}

export interface IdleHandlerDeps {
  pluginId: string;
  extraction: ExtractionDeps;
  log: { warn(message: string): void };
  notifications?: PushNotifier;
  verification?: VerificationLauncher;
  pickers?: PickerSync;
}

export type IdleOutcome = ExtractionOutcome &
  BlockerDeliveryResult & { picker: PickerOutcome | undefined };

export type IdleHandler = (
  event: IdleEvent,
) => Promise<IdleOutcome | undefined>;

const EMPTY_DELIVERY: BlockerDeliveryResult = {
  notified: 0,
  notifyFailed: 0,
  awaitingVerification: [],
};

const EMPTY_EXTRACTION: Omit<ExtractionOutcome, "threadId"> = {
  ran: false,
  model: undefined,
  created: 0,
  updated: 0,
  closed: 0,
  reopened: 0,
  restated: 0,
  carriedOver: 0,
  dropped: 0,
  newBlockers: [],
};

export function isInboxThread(thread: IdleThread, pluginId: string): boolean {
  if (thread.visibility !== "visible") return false;
  if (thread.originPluginId === pluginId) return false;
  if (thread.archivedAt !== null) return false;
  return true;
}

export function shouldExtract(
  thread: IdleThread,
  lastAssistantText: string | null,
  pluginId: string,
): boolean {
  if (!isInboxThread(thread, pluginId)) return false;
  if (lastAssistantText === null || lastAssistantText.trim() === "") {
    return false;
  }
  return true;
}

export function createIdleHandler(deps: IdleHandlerDeps): IdleHandler {
  const queues = new Map<string, Promise<unknown>>();

  const announce = async (
    thread: IdleThread,
    blockers: readonly NewBlocker[],
  ): Promise<BlockerDeliveryResult> => {
    if (blockers.length === 0) return EMPTY_DELIVERY;
    return announceBlockers(
      {
        store: deps.extraction.store,
        notify: deps.notifications,
        log: deps.log,
      },
      { id: thread.id, title: thread.title ?? null },
      blockers,
    );
  };

  const run = async (event: IdleEvent): Promise<IdleOutcome | undefined> => {
    const { thread, lastAssistantText } = event;
    if (!isInboxThread(thread, deps.pluginId)) return undefined;

    let picker: PickerOutcome | undefined;
    let asked: BlockerDeliveryResult = EMPTY_DELIVERY;
    try {
      picker = await deps.pickers?.sync(thread.id);
      if (picker !== undefined) {
        asked = await announce(thread, picker.newBlockers);
      }
    } catch (error: unknown) {
      deps.log.warn(
        `thread-inbox could not sync ${thread.id}'s question pickers: ${errorMessage(error)}`,
      );
    }

    if (!shouldExtract(thread, lastAssistantText, deps.pluginId)) {
      if (picker === undefined) return undefined;
      return {
        threadId: thread.id,
        ...EMPTY_EXTRACTION,
        ...asked,
        picker,
      };
    }

    try {
      const outcome = await extractThreadItems(
        deps.extraction,
        {
          id: thread.id,
          projectId: thread.projectId,
          title: thread.title ?? null,
        },
        lastAssistantText ?? "",
      );
      const delivery = await announce(thread, outcome.newBlockers);
      deps.verification?.start();
      return {
        ...outcome,
        notified: asked.notified + delivery.notified,
        notifyFailed: asked.notifyFailed + delivery.notifyFailed,
        awaitingVerification: [
          ...asked.awaitingVerification,
          ...delivery.awaitingVerification,
        ],
        picker,
      };
    } catch (error: unknown) {
      deps.log.warn(
        `extraction for ${thread.id} failed: ${errorMessage(error)}`,
      );
      return undefined;
    }
  };

  return (event) => {
    const previous = queues.get(event.thread.id) ?? Promise.resolve();
    const next = previous.then(
      () => run(event),
      () => run(event),
    );
    queues.set(event.thread.id, next);
    return next.finally(() => {
      if (queues.get(event.thread.id) === next) queues.delete(event.thread.id);
    });
  };
}
