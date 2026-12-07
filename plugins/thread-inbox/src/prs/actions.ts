import { errorMessage } from "../errors.js";
import type { ThreadTitles } from "../filing/filer.js";
import type { WorkspaceSource } from "../filing/workspaces.js";
import type { InboxStore, Item } from "../store/types.js";
import { prBrief, startedReason } from "./text.js";
import {
  PrError,
  type PrAction,
  type PrActionInput,
  type PrActionOutput,
} from "./types.js";

export interface PrChildStarter {
  startChild(input: {
    threadId: string;
    text: string;
  }): Promise<{ childThreadId: string }>;
}

export interface PrActionDeps {
  store: Pick<InboxStore, "getItem" | "appendEvent">;
  workspaces: Pick<WorkspaceSource, "workspaceFor">;
  threads: ThreadTitles;
  starter: PrChildStarter;
  log?: { warn(message: string): void };
  changed?: () => void;
}

export interface PrActions {
  press(input: PrActionInput): Promise<PrActionOutput>;
}

function requireOpenPullRequest(item: Item | undefined): Item {
  if (item === undefined) {
    throw new PrError("item-missing", "there is no such item");
  }
  if (item.kind !== "pr" || item.pullRequest === undefined) {
    throw new PrError(
      "not-a-pull-request",
      "only a pull request item can fix a check, resolve conflicts or land",
    );
  }
  if (item.status === "closed") {
    throw new PrError(
      "item-closed",
      "this pull request item is already closed",
    );
  }
  return item;
}

export function createPrActions(deps: PrActionDeps): PrActions {
  const inFlight = new Map<string, Promise<PrActionOutput>>();

  const start = async (
    item: Item,
    action: PrAction,
  ): Promise<PrActionOutput> => {
    const pullRequest = item.pullRequest;
    if (pullRequest === undefined) {
      throw new PrError(
        "not-a-pull-request",
        "that item names no pull request",
      );
    }
    const workspace = await deps.workspaces
      .workspaceFor(item.threadId)
      .catch(() => null);
    const title = await deps.threads.title(item.threadId).catch(() => null);
    const text = prBrief({
      pr: pullRequest,
      action,
      threadId: item.threadId,
      threadTitle: title,
      state: item.detail ?? "the last refresh did not say what blocks it",
      workspacePath: workspace?.path ?? null,
    });
    let childThreadId: string;
    try {
      const started = await deps.starter.startChild({
        threadId: item.threadId,
        text,
      });
      childThreadId = started.childThreadId;
    } catch (error: unknown) {
      const message = errorMessage(error);
      deps.log?.warn(
        `thread-inbox could not start a child thread for ${item.id}: ${message}`,
      );
      throw new PrError("action-failed", `nothing was started: ${message}`);
    }
    const reason = startedReason(action, pullRequest, childThreadId);
    try {
      await deps.store.appendEvent({
        kind: "child-started",
        threadId: item.threadId,
        itemId: item.id,
        reason,
      });
    } catch (error: unknown) {
      deps.log?.warn(
        `thread-inbox started ${childThreadId} for ${item.id} but could not record it: ${errorMessage(error)}`,
      );
    }
    deps.changed?.();
    return { itemId: item.id, action, childThreadId };
  };

  return {
    async press(input) {
      const item = requireOpenPullRequest(
        await deps.store.getItem(input.itemId),
      );
      const key = `${item.id}\u0000${input.action}`;
      const pending = inFlight.get(key);
      if (pending !== undefined) return pending;
      const run = start(item, input.action).finally(() => {
        inFlight.delete(key);
      });
      inFlight.set(key, run);
      return run;
    },
  };
}
