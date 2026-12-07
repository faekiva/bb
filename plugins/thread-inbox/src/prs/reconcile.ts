import { FORGE_LABELS } from "../filing/types.js";
import type {
  InboxStore,
  Item,
  ItemPatch,
  PullRequestRef,
} from "../store/types.js";
import { actionsFor, classifyPullRequest } from "./classify.js";
import type { FoundPullRequest } from "./discover.js";
import type { PrEntry, PrObservation } from "./types.js";

export interface PrReconcileDeps {
  store: Pick<
    InboxStore,
    "listItems" | "createItem" | "updateItem" | "closeItem" | "appendEvent"
  >;
  now?: () => Date;
}

export interface PrReconcileOutcome {
  readonly entries: PrEntry[];
  readonly created: number;
  readonly updated: number;
  readonly closed: number;
}

function refOf(pr: PrObservation): PullRequestRef {
  return {
    forge: pr.forge,
    host: pr.host,
    repo: pr.repo,
    number: pr.number,
    url: pr.url,
    title: pr.title,
    branch: pr.branch,
    baseBranch: pr.baseBranch,
  };
}

function samePullRequest(left: PullRequestRef, pr: PrObservation): boolean {
  return (
    left.forge === pr.forge &&
    left.host.toLowerCase() === pr.host.toLowerCase() &&
    left.repo.toLowerCase() === pr.repo.toLowerCase() &&
    left.number === pr.number
  );
}

function mentionsPullRequest(item: Item, pr: PrObservation): boolean {
  if (item.text.includes(pr.url)) return true;
  const number = new RegExp(`#${String(pr.number)}(?!\\d)`, "u");
  return number.test(item.text) || number.test(item.detail ?? "");
}

function itemText(pr: PrObservation): string {
  return `PR #${String(pr.number)} on ${FORGE_LABELS[pr.forge]}: ${pr.title}`;
}

function findExisting(
  items: readonly Item[],
  pr: PrObservation,
): Item | undefined {
  const exact = items.find(
    (item) =>
      item.pullRequest !== undefined && samePullRequest(item.pullRequest, pr),
  );
  if (exact !== undefined) return exact;
  const mentioned = items.find(
    (item) => item.pullRequest === undefined && mentionsPullRequest(item, pr),
  );
  if (mentioned !== undefined) return mentioned;
  const adoptable = items.filter((item) => item.pullRequest === undefined);
  return adoptable.length === 1 ? adoptable[0] : undefined;
}

export async function reconcilePullRequests(
  deps: PrReconcileDeps,
  found: readonly FoundPullRequest[],
): Promise<PrReconcileOutcome> {
  const now = deps.now ?? (() => new Date());
  const at = now().toISOString();
  const openByThread = new Map<string, Item[]>();
  const entries: PrEntry[] = [];
  let created = 0;
  let updated = 0;
  let closed = 0;

  const openItems = async (threadId: string): Promise<Item[]> => {
    const cached = openByThread.get(threadId);
    if (cached !== undefined) return cached;
    const items = await deps.store.listItems({
      threadId,
      kinds: ["pr"],
      status: "open",
    });
    openByThread.set(threadId, items);
    return items;
  };

  const forget = (threadId: string, itemId: string): void => {
    const cached = openByThread.get(threadId);
    if (cached === undefined) return;
    openByThread.set(
      threadId,
      cached.filter((item) => item.id !== itemId),
    );
  };

  for (const { threadId, pr } of found) {
    const items = await openItems(threadId);
    if (pr.state !== "open") {
      const named = items.filter((item) =>
        item.pullRequest === undefined
          ? mentionsPullRequest(item, pr)
          : samePullRequest(item.pullRequest, pr),
      );
      const adoptable = items.filter((item) => item.pullRequest === undefined);
      const subjects =
        named.length > 0 ? named : adoptable.length === 1 ? adoptable : [];
      for (const subject of subjects) {
        const merged = pr.state === "merged";
        const evidence = merged
          ? `PR #${String(pr.number)} merged: ${pr.title}`
          : `PR #${String(pr.number)} was closed without merging: ${pr.title}`;
        if (merged) {
          await deps.store.appendEvent({
            kind: "pr-merged",
            threadId,
            itemId: subject.id,
            reason: `${evidence} (${pr.url})`,
          });
        }
        await deps.store.closeItem(subject.id, {
          how: merged ? "handled" : "moot",
          evidence,
        });
        forget(threadId, subject.id);
        closed += 1;
      }
      continue;
    }

    const classification = classifyPullRequest(pr);
    const text = itemText(pr);
    const existing = findExisting(items, pr);
    let itemId: string;
    if (existing === undefined) {
      const createdItem = await deps.store.createItem({
        threadId,
        kind: "pr",
        text,
        detail: classification.detail,
        pullRequest: refOf(pr),
      });
      items.push(createdItem);
      itemId = createdItem.id;
      created += 1;
    } else {
      const patch: ItemPatch = { lastSeenAt: at };
      if (existing.text !== text) patch.text = text;
      if (existing.detail !== classification.detail) {
        patch.detail = classification.detail;
      }
      if (existing.pullRequest === undefined) {
        patch.pullRequest = refOf(pr);
      }
      await deps.store.updateItem(existing.id, patch);
      itemId = existing.id;
      updated += 1;
    }

    entries.push({
      itemId,
      threadId,
      pullRequest: pr,
      phase: classification.phase,
      reasons: [...classification.reasons],
      actions: actionsFor(pr),
      observedAt: at,
    });
  }

  return { entries, created, updated, closed };
}
