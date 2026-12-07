import type { Item } from "../store/types.js";
import type { WorkspaceState } from "./host-contract.js";
import type { SweepThread } from "./threads.js";
import type { Hold, HoldCode } from "./types.js";

export const STALE_AFTER_MS = 24 * 60 * 60 * 1000;

const MAX_DETAIL_ITEMS = 3;
const MAX_ITEM_CHARS = 120;

export function actionableItems(items: readonly Item[]): Item[] {
  return items.filter(
    (item) => item.status === "open" && item.kind !== "status",
  );
}

export function statusItems(items: readonly Item[]): Item[] {
  return items.filter((item) => item.status === "open" && item.kind === "status");
}

function shorten(text: string): string {
  const flat = text.trim().replace(/\s+/gu, " ");
  return flat.length <= MAX_ITEM_CHARS
    ? flat
    : `${flat.slice(0, MAX_ITEM_CHARS - 1)}…`;
}

function listItems(items: readonly Item[]): string {
  return listTexts(items.map((item) => item.text));
}

function listTexts(texts: readonly string[]): string {
  const shown = texts.slice(0, MAX_DETAIL_ITEMS).map((text) => shorten(text));
  const rest = texts.length - shown.length;
  const more = rest > 0 ? `, and ${String(rest)} more` : "";
  return `${shown.join("; ")}${more}`;
}

export interface OpenDescendant {
  threadId: string;
  title: string;
}

export interface StaticHoldInput {
  thread: SweepThread;
  openItems: readonly Item[];
  openDescendants: readonly OpenDescendant[];
}

export function holdOfThread({
  thread,
  openItems,
  openDescendants,
}: StaticHoldInput): Hold | null {
  if (thread.status !== "idle") {
    return {
      code: "running",
      detail:
        thread.status === "error"
          ? "Its last turn failed, so it is not idle."
          : `It is ${thread.status}, not idle.`,
    };
  }
  if (thread.failure !== null) {
    return {
      code: "failed-turn",
      detail: `Its last turn failed (${thread.failure}).`,
    };
  }
  if (thread.queuedMessageCount > 0) {
    return {
      code: "pending-interaction",
      detail:
        thread.queuedMessageCount === 1
          ? "It holds a queued message that has not been sent."
          : `It holds ${String(thread.queuedMessageCount)} queued messages.`,
    };
  }

  const actionable = actionableItems(openItems);
  const pullRequests = actionable.filter((item) => item.kind === "pr");
  if (pullRequests.length > 0) {
    return {
      code: "open-pull-request",
      detail: `Its pull request is still open: ${listItems(pullRequests)}`,
    };
  }
  if (actionable.length > 0) {
    return {
      code: "open-items",
      detail: `Something in it is still waiting on you: ${listItems(actionable)}`,
    };
  }

  const first = openDescendants[0];
  if (first !== undefined) {
    return {
      code: "open-descendants",
      detail:
        openDescendants.length === 1
          ? `Its child thread "${first.title}" is still open.`
          : `${String(openDescendants.length)} threads under it are still open.`,
    };
  }

  if (statusItems(openItems).length === 0) {
    return {
      code: "not-extracted",
      detail:
        "Its items were never read from a reply, so nothing here says it is finished.",
    };
  }

  return null;
}

export interface ContentHoldInput {
  workspace: WorkspaceState | null;
  lastReply: string | null;
  interactions: number;
}

export function holdOfContent({
  workspace,
  lastReply,
  interactions,
}: ContentHoldInput): Hold | null {
  if (interactions > 0) {
    return {
      code: "pending-interaction",
      detail:
        "It is waiting on an answer from you in bb, so archiving it would drop that.",
    };
  }
  if (lastReply === null || lastReply.trim() === "") {
    return {
      code: "empty-last-reply",
      detail: "Its last reply is empty, so nothing shows it finished.",
    };
  }
  if (workspace === null) return null;
  if (workspace.problem !== null) {
    return {
      code: "workspace-unreadable",
      detail: `Its checkout could not be read: ${workspace.problem}`,
    };
  }
  if (workspace.uncommitted.length > 0) {
    return {
      code: "uncommitted-work",
      detail: `Uncommitted work in ${workspace.branch ?? "the checkout"}: ${workspace.uncommitted
        .slice(0, MAX_DETAIL_ITEMS)
        .join("; ")}`,
    };
  }
  const unpushed = workspace.unpushed;
  if (unpushed.length > 0) {
    return {
      code: "unpushed-commits",
      detail: `Commit${unpushed.length === 1 ? "" : "s"} that never left the machine: ${listTexts(
        unpushed.map((commit) => commit.subject),
      )}`,
    };
  }
  return null;
}

const PLAIN_FOLLOW: Partial<Record<HoldCode, string>> = {
  "uncommitted-work": "Nothing shows that work exists anywhere else.",
  "unpushed-commits": "Archiving it would strand them.",
  "workspace-unreadable": "Nothing proves its work is safe to drop.",
  "not-extracted": "Nothing here says it is finished.",
  "empty-last-reply": "Archiving it would be a guess.",
};

export function plainHoldReason(hold: Hold): string {
  const detail = hold.detail.trim();
  const follow = PLAIN_FOLLOW[hold.code];
  return follow === undefined ? detail : `${detail} ${follow}`;
}
