import { errorMessage } from "../errors.js";
import type { NewBlocker } from "../extraction/blocking.js";
import { type ArchivedProbe, closeOpenItems } from "../lifecycle/archive.js";
import type { InboxStore, Item, ItemPicker } from "../store/types.js";
import {
  type PendingPicker,
  pickerClosure,
  pickerItemFields,
  pickerKey,
} from "./picker.js";
import type { PickerSource } from "./source.js";

export interface PickerSyncLogger {
  warn(message: string): void;
}

export interface PickerSyncDeps {
  store: InboxStore;
  source: PickerSource;
  log: PickerSyncLogger;
  changed?: () => void;
  now?: () => Date;
  archived?: ArchivedProbe;
}

export interface PickerOutcome {
  threadId: string;
  created: number;
  updated: number;
  closed: number;
  unchanged: number;
  newBlockers: NewBlocker[];
  failed: boolean;
}

export interface PickerReport {
  threads: number;
  created: number;
  updated: number;
  closed: number;
  failed: number;
  newBlockers: NewBlocker[];
}

export interface PickerSync {
  sync(threadId: string): Promise<PickerOutcome>;
  reconcile(threadIds?: readonly string[]): Promise<PickerReport>;
}

const RECONCILE_CONCURRENCY = 4;

export function createPickerSync(deps: PickerSyncDeps): PickerSync {
  const queues = new Map<string, Promise<unknown>>();

  const run = async (threadId: string): Promise<PickerOutcome> => {
    const outcome: PickerOutcome = {
      threadId,
      created: 0,
      updated: 0,
      closed: 0,
      unchanged: 0,
      newBlockers: [],
      failed: false,
    };

    const pending = await deps.source.pending(threadId);
    if (pending === null) {
      deps.log.warn(
        `thread-inbox left ${threadId}'s answers alone: its pending questions could not be read`,
      );
      outcome.failed = true;
      return outcome;
    }

    if (await archivedNow(deps, threadId)) return outcome;

    const stored = (
      await deps.store.listItems({ threadId, status: "all" })
    ).filter(isPickerItem);
    const storedByKey = new Map(
      stored.map((item) => [pickerKey(pickerOf(item)), item]),
    );
    const storedByText = new Map(
      stored
        .filter((item) => item.status === "open")
        .map((item) => [normalizeQuestion(item.text), item]),
    );
    const at = (deps.now ?? (() => new Date()))().toISOString();
    const live = new Set<string>();
    const adopted = new Set<string>();

    for (const picker of pending) {
      if (picker.status === "resolved" || picker.status === "interrupted") {
        continue;
      }
      for (const question of picker.questions) {
        const key = pickerKey(question.picker);
        live.add(key);
        const fields = pickerItemFields(question);
        const existing = storedByKey.get(key);
        if (existing === undefined) {
          const repeat = storedByText.get(normalizeQuestion(fields.text));
          if (repeat !== undefined && !adopted.has(repeat.id)) {
            await deps.store.updateItem(repeat.id, {
              picker: question.picker,
              text: fields.text,
              detail: fields.detail,
              answers: fields.answers,
              blocking: true,
              lastSeenAt: at,
            });
            adopted.add(repeat.id);
            storedByKey.set(key, repeat);
            outcome.updated += 1;
            continue;
          }
          const created = await deps.store.createItem({
            threadId,
            kind: "ask",
            picker: question.picker,
            blocking: true,
            text: fields.text,
            detail: fields.detail,
            answers: fields.answers,
          });
          outcome.created += 1;
          storedByKey.set(key, created);
          storedByText.set(normalizeQuestion(fields.text), created);
          outcome.newBlockers.push({
            itemId: created.id,
            threadId,
            kind: "ask",
            text: created.text,
          });
          continue;
        }
        if (existing.status !== "open") continue;
        if (rewritten(existing, fields)) {
          await deps.store.updateItem(existing.id, {
            text: fields.text,
            detail: fields.detail,
            answers: fields.answers,
            blocking: true,
            lastSeenAt: at,
          });
          outcome.updated += 1;
          continue;
        }
        await deps.store.updateItem(existing.id, { lastSeenAt: at });
        outcome.unchanged += 1;
      }
    }

    for (const item of stored) {
      if (item.status !== "open") continue;
      if (adopted.has(item.id)) continue;
      const picker = pickerOf(item);
      if (live.has(pickerKey(picker))) continue;
      const settled = await settledPicker(deps, threadId, picker);
      if (settled === undefined) {
        outcome.failed = true;
        continue;
      }
      const question = settled.questions.find(
        (candidate) => candidate.picker.questionId === picker.questionId,
      );
      const closure = pickerClosure(settled, question);
      if (closure === undefined) continue;
      await deps.store.closeItem(item.id, closure);
      outcome.closed += 1;
    }

    if (outcome.created + outcome.updated + outcome.closed > 0) {
      if (await archivedNow(deps, threadId)) {
        outcome.closed += await closeOpenItems(
          { store: deps.store, log: deps.log },
          threadId,
        );
        outcome.newBlockers = [];
      }
      deps.changed?.();
    }
    return outcome;
  };

  const serialized = (threadId: string): Promise<PickerOutcome> => {
    const previous = queues.get(threadId) ?? Promise.resolve();
    const next = previous.then(
      () => run(threadId),
      () => run(threadId),
    );
    queues.set(threadId, next);
    return next.finally(() => {
      if (queues.get(threadId) === next) queues.delete(threadId);
    });
  };

  return {
    sync: (threadId) => serialized(threadId),

    async reconcile(threadIds) {
      const ids =
        threadIds === undefined ? await threadsWithPickerItems(deps) : threadIds;
      const report: PickerReport = {
        threads: ids.length,
        created: 0,
        updated: 0,
        closed: 0,
        failed: 0,
        newBlockers: [],
      };
      const queue = [...ids];
      const workers = Array.from(
        { length: Math.max(1, Math.min(RECONCILE_CONCURRENCY, queue.length)) },
        async () => {
          for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
            const outcome = await serialized(id);
            report.created += outcome.created;
            report.updated += outcome.updated;
            report.closed += outcome.closed;
            report.newBlockers.push(...outcome.newBlockers);
            if (outcome.failed) report.failed += 1;
          }
        },
      );
      await Promise.all(workers);
      return report;
    },
  };
}

async function settledPicker(
  deps: PickerSyncDeps,
  threadId: string,
  picker: ItemPicker,
): Promise<PendingPicker | undefined> {
  const settled = await deps.source.read(threadId, picker.interactionId);
  if (settled === undefined) {
    deps.log.warn(
      `thread-inbox left the question ${picker.interactionId} on ${threadId} open: its picker could not be read`,
    );
  }
  return settled;
}

async function threadsWithPickerItems(
  deps: PickerSyncDeps,
): Promise<string[]> {
  try {
    const open = await deps.store.listItems({ status: "open" });
    return [...new Set(open.filter(isPickerItem).map((item) => item.threadId))];
  } catch (error: unknown) {
    deps.log.warn(
      `thread-inbox could not list the questions it holds: ${errorMessage(error)}`,
    );
    return [];
  }
}

function archivedNow(
  deps: PickerSyncDeps,
  threadId: string,
): Promise<boolean> {
  return deps.archived === undefined
    ? Promise.resolve(false)
    : deps.archived(threadId);
}

function normalizeQuestion(text: string): string {
  return text.trim().replace(/\s+/gu, " ").toLowerCase();
}

function isPickerItem(item: Item): boolean {
  return item.picker !== undefined;
}

function pickerOf(item: Item): ItemPicker {
  if (item.picker === undefined) {
    throw new Error(`item ${item.id} carries no picker`);
  }
  return item.picker;
}

function rewritten(
  item: Item,
  fields: ReturnType<typeof pickerItemFields>,
): boolean {
  return (
    item.text !== fields.text ||
    item.detail !== fields.detail ||
    item.blocking !== true ||
    JSON.stringify(item.answers) !== JSON.stringify(fields.answers)
  );
}
