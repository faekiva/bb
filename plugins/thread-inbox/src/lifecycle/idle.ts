import { errorMessage } from "../errors.js";
import {
  type ExtractionDeps,
  type ExtractionOutcome,
  extractThreadItems,
} from "../extraction/extract.js";
import {
  type BlockerDeliveryResult,
  notifyBlockers,
} from "../notifications/deliver.js";
import type { PushNotifier } from "../notifications/types.js";
import { markAwaitingVerification } from "../notifications/verified.js";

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
}

export type IdleOutcome = ExtractionOutcome & BlockerDeliveryResult;

export type IdleHandler = (
  event: IdleEvent,
) => Promise<IdleOutcome | undefined>;

export function shouldExtract(
  thread: IdleThread,
  lastAssistantText: string | null,
  pluginId: string,
): boolean {
  if (lastAssistantText === null || lastAssistantText.trim() === "") {
    return false;
  }
  if (thread.visibility !== "visible") return false;
  if (thread.originPluginId === pluginId) return false;
  if (thread.archivedAt !== null) return false;
  return true;
}

export function createIdleHandler(deps: IdleHandlerDeps): IdleHandler {
  const queues = new Map<string, Promise<unknown>>();

  const run = async (event: IdleEvent): Promise<IdleOutcome | undefined> => {
    const { thread, lastAssistantText } = event;
    if (!shouldExtract(thread, lastAssistantText, deps.pluginId)) {
      return undefined;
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
      const delivery = await notifyBlockers(
        { notify: deps.notifications, log: deps.log },
        { id: thread.id, title: thread.title ?? null },
        outcome.newBlockers,
      );
      await markAwaitingVerification(
        { store: deps.extraction.store, log: deps.log },
        delivery.awaitingVerification,
      );
      deps.verification?.start();
      return { ...outcome, ...delivery };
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
