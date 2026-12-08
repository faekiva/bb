import type { FocusSignal } from "../focus.js";
import type { ArchivedProbe } from "../lifecycle/archive.js";
import type { ModelClient } from "../model/client.js";
import type { ExtractionModels } from "../settings.js";
import type {
  InboxStore,
  Item,
  ItemPatch,
  NewItem,
} from "../store/types.js";
import { type NewBlocker, isBlockingItemKind } from "./blocking.js";
import { buildExtractionPrompt } from "./prompt.js";
import {
  recentlyClosed,
  reopenReason,
  restatedClosedItem,
} from "./recent.js";
import { type ExtractedItem, parseExtractionOutput } from "./schema.js";

export interface ExtractionLogger {
  warn(message: string): void;
}

export interface ExtractionDeps {
  store: InboxStore;
  model: ModelClient;
  focus: FocusSignal;
  models: () => Promise<ExtractionModels>;
  log?: ExtractionLogger;
  now?: () => Date;
  archived?: ArchivedProbe;
}

export interface ExtractionTarget {
  id: string;
  projectId: string;
  title?: string | null;
}

export interface ExtractionOutcome {
  threadId: string;
  ran: boolean;
  model: string | undefined;
  created: number;
  updated: number;
  closed: number;
  reopened: number;
  restated: number;
  carriedOver: number;
  dropped: number;
  newBlockers: NewBlocker[];
}

export async function extractThreadItems(
  deps: ExtractionDeps,
  target: ExtractionTarget,
  reply: string,
): Promise<ExtractionOutcome> {
  const outcome: ExtractionOutcome = {
    threadId: target.id,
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

  const text = reply.trim();
  if (text === "") return outcome;

  const now = (deps.now ?? (() => new Date()))();
  const threadItems = await deps.store.listItems({
    threadId: target.id,
    status: "all",
  });
  const openItems = threadItems.filter((item) => item.status === "open");
  const recentClosed = recentlyClosed(threadItems, { now });
  const pickerItems = openItems.filter((item) => item.picker !== undefined);
  const pickerIds = new Set(pickerItems.map((item) => item.id));
  const pickerTexts = new Set(pickerItems.map((item) => normalize(item.text)));
  const ownItems = openItems.filter((item) => item.picker === undefined);
  const models = await deps.models();
  const model = deps.focus.isFocused(target.id)
    ? models.focused
    : models.unfocused;
  outcome.model = model;

  const raw = await deps.model.complete({
    model,
    projectId: target.projectId,
    prompt: buildExtractionPrompt({
      thread: { id: target.id, title: target.title ?? null },
      reply: text,
      openItems,
      recentlyClosed: recentClosed,
    }),
  });

  const parsed = parseExtractionOutput(raw);
  if (parsed === undefined) {
    deps.log?.warn(
      `extraction for ${target.id}: the model returned no usable JSON; nothing changed`,
    );
    return outcome;
  }

  if (deps.archived !== undefined && (await deps.archived(target.id))) {
    deps.log?.warn(
      `extraction for ${target.id}: the thread was archived while its reply was being read; nothing changed`,
    );
    return outcome;
  }

  outcome.dropped = parsed.dropped;
  if (parsed.dropped > 0) {
    deps.log?.warn(
      `extraction for ${target.id}: dropped ${parsed.dropped} unusable entries`,
    );
  }

  const at = now.toISOString();
  const openById = new Map(ownItems.map((item) => [item.id, item]));
  const closedNow = new Set<string>();
  const touched = new Set<string>();
  const blockingBefore = new Set(
    openItems
      .filter((item) => item.blocking && isBlockingItemKind(item.kind))
      .map((item) => item.id),
  );
  const recordedBlockers = new Set<string>();

  const recordBlocker = (item: Item): void => {
    if (item.status !== "open") return;
    if (!item.blocking || !isBlockingItemKind(item.kind)) return;
    if (blockingBefore.has(item.id) || recordedBlockers.has(item.id)) return;
    recordedBlockers.add(item.id);
    const premise = (item.premise ?? "").trim();
    outcome.newBlockers.push({
      itemId: item.id,
      threadId: item.threadId,
      kind: item.kind,
      text: item.text,
      ...(premise === "" ? {} : { premise }),
    });
  };

  for (const closure of parsed.closed) {
    const item = openById.get(closure.id);
    if (item === undefined || closedNow.has(item.id)) continue;
    await deps.store.closeItem(item.id, {
      how: closure.how,
      ...(closure.evidence === undefined ? {} : { evidence: closure.evidence }),
    });
    closedNow.add(item.id);
    outcome.closed += 1;
  }

  const closedThisRun = (): Item[] =>
    [...closedNow].flatMap((id) => {
      const item = openById.get(id);
      return item === undefined ? [] : [item];
    });

  const statusIds = new Set<string>();

  for (const entry of singleStatus(parsed.items)) {
    if (restatesPicker(entry, pickerIds, pickerTexts)) {
      outcome.dropped += 1;
      continue;
    }
    const rewritten = resolveTarget(entry, ownItems, openById, closedNow);
    if (rewritten === undefined) {
      const restated = restatedClosedItem(
        entry,
        entry.kind === "status"
          ? []
          : [...closedThisRun(), ...recentClosed],
      );
      if (restated !== undefined) {
        const reopened = await reopenRestated(
          deps.store,
          restated,
          entry,
          at,
          closedNow,
        );
        if (reopened === undefined) {
          outcome.restated += 1;
          continue;
        }
        touched.add(reopened.id);
        outcome.reopened += 1;
        recordBlocker(reopened);
        continue;
      }
      const created = await deps.store.createItem(toNewItem(target.id, entry));
      outcome.created += 1;
      if (created.kind === "status") statusIds.add(created.id);
      recordBlocker(created);
      continue;
    }
    if (touched.has(rewritten.id)) continue;
    const updated = await deps.store.updateItem(
      rewritten.id,
      patchFor(entry, rewritten, at),
    );
    touched.add(rewritten.id);
    outcome.updated += 1;
    if (rewritten.kind === "status") statusIds.add(rewritten.id);
    recordBlocker(updated);
  }

  if (statusIds.size > 0) {
    const statuses = await deps.store.listItems({
      threadId: target.id,
      kinds: ["status"],
    });
    for (const item of statuses) {
      if (statusIds.has(item.id) || closedNow.has(item.id)) continue;
      await deps.store.closeItem(item.id, {
        how: "handled",
        evidence: "superseded by a newer status line",
      });
      closedNow.add(item.id);
      outcome.closed += 1;
    }
  }

  for (const item of openItems) {
    if (closedNow.has(item.id) || touched.has(item.id)) continue;
    await deps.store.updateItem(item.id, { lastSeenAt: at });
    outcome.carriedOver += 1;
  }

  outcome.ran = true;
  return outcome;
}

function singleStatus(items: ExtractedItem[]): ExtractedItem[] {
  let last = -1;
  items.forEach((item, index) => {
    if (item.kind === "status") last = index;
  });
  return items.filter((item, index) => item.kind !== "status" || index === last);
}

function restatesPicker(
  entry: ExtractedItem,
  pickerIds: ReadonlySet<string>,
  pickerTexts: ReadonlySet<string>,
): boolean {
  if (entry.id !== undefined && pickerIds.has(entry.id)) return true;
  return pickerTexts.has(normalize(entry.text));
}

function resolveTarget(
  entry: ExtractedItem,
  openItems: Item[],
  openById: Map<string, Item>,
  closedNow: ReadonlySet<string>,
): Item | undefined {
  if (entry.id !== undefined && !closedNow.has(entry.id)) {
    const byId = openById.get(entry.id);
    if (byId !== undefined && byId.kind === entry.kind) return byId;
  }
  const text = normalize(entry.text);
  const sameText = openItems.find(
    (candidate) =>
      !closedNow.has(candidate.id) &&
      candidate.kind === entry.kind &&
      normalize(candidate.text) === text,
  );
  if (sameText !== undefined) return sameText;
  if (entry.kind !== "status") return undefined;
  return openItems.find(
    (candidate) => !closedNow.has(candidate.id) && candidate.kind === "status",
  );
}

async function reopenRestated(
  store: InboxStore,
  restated: Item,
  entry: ExtractedItem,
  at: string,
  closedNow: ReadonlySet<string>,
): Promise<Item | undefined> {
  if (entry.id !== restated.id) return undefined;
  if (closedNow.has(restated.id)) return undefined;
  const reopened = await store.reopenItem(
    restated.id,
    reopenReason(entry.text),
  );
  return store.updateItem(reopened.id, patchFor(entry, reopened, at));
}

function toNewItem(threadId: string, entry: ExtractedItem): NewItem {
  return {
    threadId,
    kind: entry.kind,
    text: entry.text,
    answers: entry.answers,
    blocking: entry.blocking === true && isBlockingItemKind(entry.kind),
    ...(entry.detail === undefined ? {} : { detail: entry.detail }),
    ...(entry.premise === undefined ? {} : { premise: entry.premise }),
  };
}

function patchFor(entry: ExtractedItem, existing: Item, at: string): ItemPatch {
  const patch: ItemPatch = { text: entry.text, lastSeenAt: at };
  if (entry.answers.length > 0) patch.answers = entry.answers;
  if (entry.blocking !== undefined) {
    patch.blocking = entry.blocking && isBlockingItemKind(entry.kind);
  }
  if (entry.detail !== undefined) patch.detail = entry.detail;
  if (entry.premise !== undefined) patch.premise = entry.premise;
  if (entry.premise !== undefined && entry.premise !== existing.premise) {
    patch.verification = "unverified";
    patch.verificationEvidence = null;
  }
  return patch;
}

function normalize(text: string): string {
  return text.trim().replace(/\s+/gu, " ").toLowerCase();
}
