import { errorMessage } from "../errors.js";
import type { ModelClient } from "../model/client.js";
import type { ExtractionModels } from "../settings.js";
import type { InboxStore, Item } from "../store/types.js";
import { STALE_AFTER_MS } from "./assess.js";
import { citationSupported } from "./citation.js";
import type { SweepFactsSource, ThreadFacts } from "./facts.js";
import {
  buildStalePrompt,
  parseCitation,
  parseStaleVerdicts,
  type StaleVerdict,
} from "./prompts.js";
import type { SweepThread } from "./threads.js";

export interface StaleJudge {
  verdicts(input: {
    facts: ThreadFacts;
    items: readonly Item[];
    now: Date;
  }): Promise<StaleVerdict[]>;
}

export interface StaleJudgeDeps {
  model: ModelClient;
  models: () => Promise<ExtractionModels>;
  log?: { warn(message: string): void };
}

export function createModelStaleJudge({
  model,
  models,
  log,
}: StaleJudgeDeps): StaleJudge {
  return {
    async verdicts({ facts, items, now }) {
      const { unfocused } = await models();
      let raw: string;
      try {
        raw = await model.complete({
          model: unfocused,
          projectId: facts.thread.projectId,
          prompt: buildStalePrompt({ facts, items, now }),
        });
      } catch (error: unknown) {
        log?.warn(
          `thread-inbox could not ask whether ${facts.thread.id}'s items went stale: ${errorMessage(error)}`,
        );
        return [];
      }
      return parseStaleVerdicts(raw);
    },
  };
}

export interface StaleDeps {
  store: Pick<InboxStore, "closeItem">;
  facts: SweepFactsSource;
  judge: StaleJudge;
  now?: () => Date;
  staleAfterMs?: number;
  log?: { warn(message: string): void };
}

export interface StaleInput {
  thread: SweepThread;
  items: readonly Item[];
  descendants: readonly { threadId: string; title: string }[];
  descendantItems: ReadonlyMap<string, readonly Item[]>;
}

export interface StaleOutcome {
  considered: number;
  closed: number;
  kept: number;
}

export function staleCandidates(
  items: readonly Item[],
  now: Date,
  staleAfterMs: number = STALE_AFTER_MS,
): Item[] {
  return items.filter((item) => {
    if (item.status !== "open") return false;
    if (item.kind === "status") return false;
    if (item.kind === "pr") return false;
    if (item.picker !== undefined) return false;
    if (item.verification === "verifying") return false;
    const opened = Date.parse(item.createdAt);
    if (Number.isNaN(opened)) return false;
    return now.getTime() - opened > staleAfterMs;
  });
}

export function staleRefusal(item: Item): string | null {
  if (item.kind === "pr") return "its own state decides when it closes";
  if (item.picker !== undefined) return "its live picker decides when it closes";
  return null;
}

export async function closeStaleThreadItems(
  deps: StaleDeps,
  input: StaleInput,
): Promise<StaleOutcome> {
  const now = (deps.now ?? (() => new Date()))();
  const candidates = staleCandidates(
    input.items,
    now,
    deps.staleAfterMs ?? STALE_AFTER_MS,
  );
  if (candidates.length === 0) {
    return { considered: 0, closed: 0, kept: 0 };
  }

  const facts = await deps.facts.gather({
    thread: input.thread,
    items: input.items,
    descendants: input.descendants,
    descendantItems: input.descendantItems,
  });
  const verdicts = await deps.judge.verdicts({
    facts,
    items: candidates,
    now,
  });

  const byId = new Map(candidates.map((item) => [item.id, item]));
  let closed = 0;
  for (const verdict of verdicts) {
    const item = byId.get(verdict.itemId);
    if (item === undefined) continue;
    const refusal = staleRefusal(item);
    if (refusal !== null) {
      deps.log?.warn(
        `thread-inbox kept ${itemLabel(item)} ${item.id} on ${item.threadId}: ${refusal}`,
      );
      continue;
    }
    const citation = parseCitation(verdict.source);
    if (citation === undefined || !citationSupported(facts, citation)) {
      deps.log?.warn(
        `thread-inbox kept the stale item ${item.id} on ${item.threadId}: "${verdict.source}" is not evidence gathered for it`,
      );
      continue;
    }
    if (item.kind === "offer" && verdict.how !== "resolved-elsewhere") {
      deps.log?.warn(
        `thread-inbox kept the offer ${item.id} on ${item.threadId}: nothing shows it done`,
      );
      continue;
    }
    try {
      await deps.store.closeItem(item.id, {
        how: verdict.how,
        evidence: evidenceLine(verdict),
      });
      closed += 1;
    } catch (error: unknown) {
      deps.log?.warn(
        `thread-inbox could not close the stale item ${item.id} on ${item.threadId}: ${errorMessage(error)}`,
      );
    }
  }

  return {
    considered: candidates.length,
    closed,
    kept: candidates.length - closed,
  };
}

function itemLabel(item: Item): string {
  if (item.kind === "pr") return "the pull request";
  if (item.picker !== undefined) return "the answered question";
  return `the ${item.kind}`;
}

function evidenceLine(verdict: StaleVerdict): string {
  return `${verdict.evidence} (${verdict.source})`;
}
