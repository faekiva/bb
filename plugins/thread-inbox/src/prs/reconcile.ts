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

function sameRef(left: PullRequestRef, right: PullRequestRef): boolean {
  return (
    left.forge === right.forge &&
    left.host.toLowerCase() === right.host.toLowerCase() &&
    left.repo.toLowerCase() === right.repo.toLowerCase() &&
    left.number === right.number &&
    left.url === right.url &&
    left.title === right.title &&
    left.branch === right.branch &&
    left.baseBranch === right.baseBranch
  );
}

const PR_NUMBER_PATTERNS = [
  /#(\d+)(?!\d)/gu,
  /\/(?:pulls?|merge_requests)\/(\d+)(?!\d)/gu,
] as const;

function pullRequestNumbers(item: Item): ReadonlySet<number> {
  const text = `${item.text}\n${item.detail ?? ""}`;
  const found = new Set<number>();
  for (const pattern of PR_NUMBER_PATTERNS) {
    for (const match of text.matchAll(pattern)) {
      const number = match[1];
      if (number !== undefined) found.add(Number(number));
    }
  }
  return found;
}

function namesAnyPullRequest(item: Item): boolean {
  return pullRequestNumbers(item).size > 0;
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
  const generic = items.filter(
    (item) => item.pullRequest === undefined && !namesAnyPullRequest(item),
  );
  return generic.length === 1 ? generic[0] : undefined;
}

function itemsNamingPullRequest(
  items: readonly Item[],
  pr: PrObservation,
): readonly Item[] {
  const named = items.filter((item) =>
    item.pullRequest === undefined
      ? mentionsPullRequest(item, pr)
      : samePullRequest(item.pullRequest, pr),
  );
  if (named.length > 0) return named;
  const generic = items.filter(
    (item) => item.pullRequest === undefined && !namesAnyPullRequest(item),
  );
  return generic.length === 1 ? generic : [];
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
      const subjects = itemsNamingPullRequest(items, pr);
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
    const ref = refOf(pr);
    const existing = findExisting(items, pr);
    let itemId: string;
    if (existing === undefined) {
      const createdItem = await deps.store.createItem({
        threadId,
        kind: "pr",
        text,
        detail: classification.detail,
        pullRequest: ref,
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
      if (
        existing.pullRequest === undefined ||
        !sameRef(existing.pullRequest, ref)
      ) {
        patch.pullRequest = ref;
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
