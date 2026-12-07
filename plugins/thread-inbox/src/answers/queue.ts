import type { InboxStore } from "../store/types.js";
import {
  ANSWER_UNDO_WINDOW_MS,
  type AnswerPress,
  AnswerError,
  type PendingAnswer,
} from "./types.js";

export interface AnswerDelivery {
  steerThread(input: { threadId: string; text: string }): Promise<void>;
  startChild(input: {
    threadId: string;
    text: string;
  }): Promise<{ childThreadId: string }>;
}

export interface AnswerTimers {
  set(callback: () => void, delayMs: number): unknown;
  clear(handle: unknown): void;
}

export const systemTimers: AnswerTimers = {
  set: (callback, delayMs) => setTimeout(callback, delayMs),
  clear: (handle) => {
    clearTimeout(handle as ReturnType<typeof setTimeout>);
  },
};

export interface AnswerQueueDeps {
  delivery: AnswerDelivery;
  store: Pick<InboxStore, "getItem" | "appendEvent">;
  timers?: AnswerTimers;
  windowMs?: number;
  now?: () => Date;
  log?: { warn(message: string): void };
  changed?: () => void;
}

export interface AnswerQueue {
  press(press: AnswerPress): Promise<PendingAnswer>;
  undo(itemId: string): Promise<boolean>;
  pending(query?: { threadId?: string }): PendingAnswer[];
  dispose(): void;
}

interface Scheduled {
  answer: PendingAnswer;
  handle: unknown;
}

const MAX_REASON_CHARS = 200;

export function createAnswerQueue(deps: AnswerQueueDeps): AnswerQueue {
  const timers = deps.timers ?? systemTimers;
  const windowMs = deps.windowMs ?? ANSWER_UNDO_WINDOW_MS;
  const now = deps.now ?? (() => new Date());
  const scheduled = new Map<string, Scheduled>();

  const deliver = async (answer: PendingAnswer): Promise<void> => {
    try {
      const reason =
        answer.route === "thread"
          ? await steer(deps.delivery, answer)
          : await startChild(deps.delivery, answer);
      await deps.store.appendEvent({
        kind: answer.route === "thread" ? "answer-sent" : "child-started",
        threadId: answer.threadId,
        itemId: answer.itemId,
        reason,
      });
    } catch (error: unknown) {
      deps.log?.warn(
        `answer for ${answer.itemId} was not delivered: ${messageOf(error)}`,
      );
    } finally {
      deps.changed?.();
    }
  };

  const cancel = (itemId: string): boolean => {
    const entry = scheduled.get(itemId);
    if (entry === undefined) return false;
    timers.clear(entry.handle);
    scheduled.delete(itemId);
    return true;
  };

  return {
    async press(input) {
      const item = await deps.store.getItem(input.itemId);
      if (item === undefined) {
        throw new AnswerError(
          "item-missing",
          `item ${input.itemId} is not in the inbox`,
        );
      }
      if (item.status !== "open") {
        throw new AnswerError(
          "item-closed",
          `item ${input.itemId} is already closed`,
        );
      }

      cancel(item.id);
      const pressedAt = now();
      const answer: PendingAnswer = {
        itemId: item.id,
        threadId: item.threadId,
        text: input.text,
        route: input.route,
        pressedAt: pressedAt.toISOString(),
        undoUntil: new Date(pressedAt.getTime() + windowMs).toISOString(),
      };
      const handle = timers.set(() => {
        scheduled.delete(item.id);
        void deliver(answer);
      }, windowMs);
      scheduled.set(item.id, { answer, handle });
      deps.changed?.();
      return answer;
    },

    async undo(itemId) {
      if (!cancel(itemId)) return false;
      deps.changed?.();
      return true;
    },

    pending(query) {
      const answers = [...scheduled.values()].map((entry) => entry.answer);
      const threadId = query?.threadId;
      return threadId === undefined
        ? answers
        : answers.filter((answer) => answer.threadId === threadId);
    },

    dispose() {
      for (const entry of scheduled.values()) timers.clear(entry.handle);
      scheduled.clear();
    },
  };
}

async function steer(
  delivery: AnswerDelivery,
  answer: PendingAnswer,
): Promise<string> {
  await delivery.steerThread({
    threadId: answer.threadId,
    text: answer.text,
  });
  return reason("Sent to the thread", answer.text);
}

async function startChild(
  delivery: AnswerDelivery,
  answer: PendingAnswer,
): Promise<string> {
  const { childThreadId } = await delivery.startChild({
    threadId: answer.threadId,
    text: answer.text,
  });
  return reason(`Started child thread ${childThreadId}`, answer.text);
}

function reason(what: string, text: string): string {
  const quoted = JSON.stringify(clamp(text));
  return `${what}: ${quoted}`;
}

function clamp(text: string): string {
  const flat = text.trim().replace(/\s+/gu, " ");
  return flat.length <= MAX_REASON_CHARS
    ? flat
    : `${flat.slice(0, MAX_REASON_CHARS)}…`;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
