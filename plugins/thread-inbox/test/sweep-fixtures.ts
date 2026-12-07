import type { ModelClient } from "../src/model/client.js";
import type {
  DescendantFacts,
  FactsInput,
  LaterThread,
  SweepFactsSource,
  ThreadFacts,
} from "../src/sweep/facts.js";
import type { WorkspaceState } from "../src/sweep/host-contract.js";
import type { SweepThread } from "../src/sweep/threads.js";
import type { Item, ItemKind } from "../src/store/types.js";

export const SWEEP_START = "2026-12-05T00:00:00.000Z";
export const DAY_MS = 24 * 60 * 60 * 1000;

export function sweepThread(
  input: Partial<SweepThread> & { id: string },
): SweepThread {
  return {
    projectId: "proj-1",
    title: "Ship the migration",
    parentThreadId: null,
    status: "idle",
    archivedAt: null,
    failure: null,
    queuedMessageCount: 0,
    visibility: "visible",
    originPluginId: null,
    createdAt: 0,
    updatedAt: 0,
    ...input,
  };
}

export function sweepItem(
  input: Partial<Item> & { id: string; kind: ItemKind; text: string },
): Item {
  return {
    threadId: "thr-1",
    answers: [],
    blocking: false,
    verification: "unverified",
    notifyPending: false,
    status: "open",
    createdAt: SWEEP_START,
    updatedAt: SWEEP_START,
    lastSeenAt: SWEEP_START,
    ...input,
  };
}

export function workspaceState(
  input: Partial<WorkspaceState> = {},
): WorkspaceState {
  return {
    path: "/repo/wt",
    root: "/repo/wt",
    branch: "bb/work",
    defaultBranch: "main",
    uncommitted: [],
    uncommittedDiff: "",
    unpushed: [],
    problem: null,
    ...input,
  };
}

export function atDays(days: number): string {
  return new Date(Date.parse(SWEEP_START) + days * DAY_MS).toISOString();
}

export interface FakeFactsOptions {
  workspace?: WorkspaceState | null;
  descendants?: readonly DescendantFacts[];
  laterThreads?: readonly LaterThread[];
  landed?: ThreadFacts["landed"];
  paths?: ThreadFacts["paths"];
  events?: ThreadFacts["events"];
}

export interface FakeFacts extends SweepFactsSource {
  gathered: FactsInput[];
}

export function createFakeFacts(options: FakeFactsOptions = {}): FakeFacts {
  const gathered: FactsInput[] = [];
  return {
    gathered,
    async gather(input) {
      gathered.push(input);
      return {
        thread: input.thread,
        items: input.items,
        descendants:
          options.descendants ??
          input.descendants.map((descendant) => ({
            threadId: descendant.threadId,
            title: descendant.title,
            items: input.descendantItems.get(descendant.threadId) ?? [],
            workspace: null,
          })),
        workspace: options.workspace ?? workspaceState(),
        landed: options.landed ?? [],
        paths: options.paths ?? [],
        laterThreads: options.laterThreads ?? [],
        events: options.events ?? [],
      };
    },
  };
}

export interface FakeModel extends ModelClient {
  requests: { model: string; prompt: string; projectId: string }[];
}

export function createSweepModel(replies: readonly string[]): FakeModel {
  const queued = [...replies];
  const requests: FakeModel["requests"] = [];
  return {
    requests,
    async complete(request) {
      requests.push({
        model: request.model,
        prompt: request.prompt,
        projectId: request.projectId,
      });
      const reply = queued.shift();
      if (reply === undefined) throw new Error("no model reply queued");
      return reply;
    },
  };
}

export const MODELS = async () => ({
  focused: "neuralwatt/nw-flash",
  unfocused: "neuralwatt/nw-flash-flex",
});
