import {
  createFakePluginHost,
  makeThreadResponse,
} from "@get-bb/plugin-sdk/testing";
import type { WorkspaceState } from "../src/sweep/host-contract.js";
import type { HeldThread, ShelfResurfacing } from "../src/sweep/types.js";
import plugin from "../server.js";
import {
  createPluginStorageStore,
  type PluginDatabase,
} from "../src/store/plugin-storage.js";
import type { ChangelogEvent, InboxStore, Item } from "../src/store/types.js";
import {
  askUserQuestionInteraction,
  type PickerSpec,
} from "./picker-fixtures.js";

const START = "2026-12-07T09:00:00.000Z";

type ThreadStatus =
  | "pending"
  | "idle"
  | "starting"
  | "active"
  | "stopping"
  | "error";

export interface Spec {
  id: string;
  title: string;
  status?: ThreadStatus;
  parentThreadId?: string | null;
  archivedAt?: number | null;
  environmentId?: string | null;
  workspace?: { path: string; branch: string; state?: Partial<WorkspaceState> };
  interactions?: number;
  pickers?: PickerSpec[];
  reply?: string | null;
  queuedMessageCount?: number;
  failure?: "provisioning" | null;
  liveStatus?: ThreadStatus;
  liveInteractions?: number;
  visibility?: "visible" | "hidden";
}

export interface SweepState {
  ranAt: string | null;
  held: HeldThread[];
  resurfacing: ShelfResurfacing[];
}

const STALE_MARKER = "## Items that have been open more than a day";
const HELD_MARKER = "## Threads the daily check would not archive";

export function heldReply(
  entries: readonly { id: string; reason: string }[],
): string {
  return JSON.stringify({ threads: entries });
}

export function staleReply(
  entries: readonly {
    id: string;
    how: "resolved-elsewhere" | "moot";
    evidence: string;
    source: string;
  }[],
): string {
  return JSON.stringify({ closed: entries });
}

export interface Fixture {
  harness: ReturnType<typeof createFakePluginHost>["harness"];
  bb: ReturnType<typeof createFakePluginHost>["bb"];
  store: InboxStore;
  model: (prompt: string) => string;
  prompts: string[];
  sent: { threadId: string; text: string }[];
  archived: string[];
  unarchived: string[];
  forks: () => number;
  pushes: { pluginId: string; input: Record<string, unknown> }[];
  hostMethods: () => string[];
  runSweep: () => Promise<void>;
  sweepState: () => Promise<SweepState>;
  rpc: <T>(method: string, input: unknown) => Promise<T>;
  events: () => Promise<ChangelogEvent[]>;
  items: (query?: Record<string, unknown>) => Promise<Item[]>;
  emitArchived: (threadId: string) => Promise<void>;
  emitUnarchived: (threadId: string) => Promise<void>;
  setReply: (threadId: string, reply: string) => void;
  setLiveStatus: (threadId: string, status: ThreadStatus) => void;
  settlePicker: (threadId: string, picker: PickerSpec) => void;
}

const HOSTS: { harness: { lifecycle: { dispose(): Promise<void> } } }[] = [];

export async function load(
  specs: Spec[],
  model: (prompt: string) => string,
): Promise<Fixture> {
  const sent: Fixture["sent"] = [];
  const archivedIds: string[] = [];
  const unarchivedIds: string[] = [];
  const promptsByWorker = new Map<string, string>();
  const workerIds = new Set<string>();
  const replies = new Map<string, string>();
  const livePickers = new Map<string, unknown[]>();
  const settledPickers = new Map<string, unknown[]>();
  for (const spec of specs) {
    if (spec.pickers === undefined) continue;
    livePickers.set(
      spec.id,
      spec.pickers.map((picker) =>
        askUserQuestionInteraction({ ...picker, threadId: spec.id }),
      ),
    );
  }
  const prompts: string[] = [];
  const pushes: { pluginId: string; input: Record<string, unknown> }[] = [];
  let forks = 0;
  let workers = 0;

  const byId = (threadId: string): Spec | undefined =>
    specs.find((spec) => spec.id === threadId);

  const threadOf = (spec: Spec) =>
    makeThreadResponse({
      id: spec.id,
      projectId: "proj-1",
      title: spec.title,
      titleFallback: null,
      status: spec.status ?? "idle",
      parentThreadId: spec.parentThreadId ?? null,
      archivedAt: spec.archivedAt ?? null,
      environmentId: spec.environmentId ?? null,
      queuedMessageCount: spec.queuedMessageCount ?? 0,
      visibility: spec.visibility ?? "visible",
      runtime: {
        displayStatus: spec.status ?? "idle",
        failure: spec.failure ?? null,
      },
    });

  const host = createFakePluginHost({
    pluginId: "thread-inbox",
    sdk: {
      threads: {
        list: async () => specs.map(threadOf),
        get: async ({ threadId }: { threadId: string }) => {
          const spec = byId(threadId);
          if (spec === undefined) throw new Error(`no thread ${threadId}`);
          const status = spec.liveStatus ?? spec.status ?? "idle";
          return makeThreadResponse({
            ...threadOf(spec),
            status,
            runtime: { displayStatus: status, failure: spec.failure ?? null },
          });
        },
        interactions: {
          list: async ({ threadId }: { threadId: string }) => {
            const pickers = livePickers.get(threadId);
            if (pickers !== undefined) return pickers;
            const spec = byId(threadId);
            const count = spec?.liveInteractions ?? spec?.interactions ?? 0;
            return Array.from({ length: count }, (_, index) => ({
              id: `${threadId}-i${String(index)}`,
            }));
          },
          get: async ({
            threadId,
            interactionId,
          }: {
            threadId: string;
            interactionId: string;
          }) => {
            const found = (settledPickers.get(threadId) ?? []).find(
              (candidate) =>
                (candidate as { id: string }).id === interactionId,
            );
            if (found === undefined) throw new Error("no such interaction");
            return found;
          },
        },
        output: async ({ threadId }: { threadId: string }) => {
          const prompt = promptsByWorker.get(threadId);
          if (prompt !== undefined) return { output: model(prompt) };
          if (replies.has(threadId)) return { output: replies.get(threadId) };
          return { output: byId(threadId)?.reply ?? "Nothing else to do." };
        },
        search: async () => ({
          active: {
            total: 1,
            totalCapped: false,
            results: [
              {
                thread: {
                  id: "thr-docs",
                  projectId: "proj-1",
                  title: "Runbook rewrite",
                  titleFallback: null,
                  parentThreadId: null,
                  updatedAt: Date.parse(START),
                },
                matches: [],
              },
            ],
          },
          archived: { total: 0, totalCapped: false, results: [] },
        }),
        spawn: async ({ prompt }: { prompt?: string }) => {
          const id = `thr-worker-${String(++workers)}`;
          promptsByWorker.set(id, prompt ?? "");
          workerIds.add(id);
          prompts.push(prompt ?? "");
          return { id };
        },
        wait: async ({ threadId }: { threadId: string }) => ({
          matched: true,
          target: { kind: "status" },
          thread: makeThreadResponse({ id: threadId, status: "idle" }),
          threadId,
        }),
        archive: async ({ threadId }: { threadId: string }) => {
          if (!workerIds.has(threadId)) archivedIds.push(threadId);
          return makeThreadResponse({ id: threadId, archivedAt: Date.now() });
        },
        unarchive: async ({ threadId }: { threadId: string }) => {
          unarchivedIds.push(threadId);
          return makeThreadResponse({ id: threadId });
        },
        stop: async () => ({ ok: true }),
        send: async ({
          threadId,
          input,
        }: {
          threadId: string;
          input: readonly unknown[];
        }) => {
          sent.push({
            threadId,
            text: input
              .map((block) =>
                typeof block === "object" &&
                block !== null &&
                "text" in block &&
                typeof block.text === "string"
                  ? block.text
                  : "",
              )
              .join(" "),
          });
          return { ok: true, delivery: "sent", messageSequence: 1 };
        },
        fork: async () => {
          forks += 1;
          return makeThreadResponse({ id: "thr-fork" });
        },
      },
      environments: {
        get: async ({ environmentId }: { environmentId: string }) => {
          const spec = specs.find(
            (candidate) => candidate.environmentId === environmentId,
          );
          if (spec === undefined || spec.workspace === undefined) {
            throw new Error(`no environment ${environmentId}`);
          }
          return {
            id: environmentId,
            name: "worktree",
            projectId: "proj-1",
            hostId: "host-1",
            path: spec.workspace.path,
            additionalPaths: [],
            isGitRepo: true,
            isWorktree: true,
            branchName: spec.workspace.branch,
            baseBranch: "main",
            defaultBranch: "main",
            mergeBaseBranch: null,
            status: "ready",
            statusMessage: null,
            environmentProviderId: "worktree",
            lifecycle: { phase: "active", retireAt: null, teardown: null },
            hostLifecycle: "active",
            environmentProviderSelection: null,
            environmentProviderInstanceKey: null,
            managed: true,
            heldBy: null,
            workspaceProvisionType: "worktree",
            createdAt: 0,
            updatedAt: 0,
          };
        },
        list: async () => [],
      },
      plugins: {
        callRpc: async (args: {
          pluginId: string;
          method: string;
          input?: unknown;
        }) => {
          pushes.push({
            pluginId: args.pluginId,
            input: (args.input ?? {}) as Record<string, unknown>,
          });
          return { ok: true as const, channels: ["web" as const] };
        },
      },
    },
    experimental_callHostRpc: async ({ method, input }) => {
      if (method === "workspaceState") {
        const { path } = input as { path: string };
        const spec = specs.find(
          (candidate) => candidate.workspace?.path === path,
        );
        return {
          path,
          root: path,
          branch: spec?.workspace?.branch ?? "bb/work",
          defaultBranch: "main",
          uncommitted: [],
          uncommittedDiff: "",
          unpushed: [],
          problem: null,
          ...spec?.workspace?.state,
        };
      }
      if (method === "landedSince") {
        return {
          commits: [
            {
              sha: "abc1234deadbeef0001",
              at: START,
              subject: "docs: rewrite the runbook",
              body: "",
              paths: ["docs/runbook.md"],
            },
            {
              sha: "def5678deadbeef0002",
              at: START,
              subject: "chore: unrelated tidy-up",
              body: "",
              paths: ["docs/index.md"],
            },
            {
              sha: "cafe1234deadbeef0003",
              at: START,
              subject: "fix: read the PR list fresh",
              body: "",
              paths: ["src/prs/discover.ts"],
            },
          ],
          paths: [
            { path: "docs/runbook.md", exists: true },
            { path: "docs/gone.md", exists: false },
          ],
          problem: null,
        };
      }
      return {};
    },
  });
  HOSTS.push(host);

  await plugin(host.bb);
  const store = createPluginStorageStore({
    db: host.bb.storage.database() as unknown as PluginDatabase,
  });

  return {
    harness: host.harness,
    bb: host.bb,
    store,
    model,
    prompts,
    sent,
    archived: archivedIds,
    unarchived: unarchivedIds,
    forks: () => forks,
    pushes,
    hostMethods: () =>
      host.harness.experimental_hostRpcCalls.map((call) => call.method),
    runSweep: () => host.harness.behavior.runSchedule("daily-sweep"),
    sweepState: () =>
      host.harness.behavior.callRpc("sweep_state", {}) as Promise<SweepState>,
    rpc: <T>(method: string, input: unknown) =>
      host.harness.behavior.callRpc(method, input) as Promise<T>,
    events: async () =>
      (
        (await host.harness.behavior.callRpc("changelog_list", {})) as {
          events: ChangelogEvent[];
        }
      ).events,
    items: async (query: Record<string, unknown> = {}) =>
      (
        (await host.harness.behavior.callRpc("items_list", {
          status: "all",
          ...query,
        })) as { items: Item[] }
      ).items,
    emitArchived: async (threadId: string) => {
      const spec = byId(threadId);
      await host.harness.behavior.emitThreadEvent("thread.archived", {
        thread: makeThreadResponse({
          id: threadId,
          title: spec?.title ?? threadId,
          archivedAt: Date.now(),
        }),
      });
    },
    emitUnarchived: async (threadId: string) => {
      const spec = byId(threadId);
      await host.harness.behavior.emitThreadEvent("thread.unarchived", {
        thread: makeThreadResponse({
          id: threadId,
          title: spec?.title ?? threadId,
        }),
      });
    },
    setReply: (threadId: string, reply: string) => {
      replies.set(threadId, reply);
    },
    setLiveStatus: (threadId: string, status: ThreadStatus) => {
      const spec = byId(threadId);
      if (spec !== undefined) spec.liveStatus = status;
    },
    settlePicker: (threadId: string, picker: PickerSpec) => {
      const interaction = askUserQuestionInteraction({
        ...picker,
        threadId,
      });
      const live = (livePickers.get(threadId) ?? []).filter(
        (candidate) =>
          (candidate as { id: string }).id !== picker.interactionId,
      );
      if (live.length === 0) livePickers.delete(threadId);
      else livePickers.set(threadId, live);
      settledPickers.set(threadId, [
        ...(settledPickers.get(threadId) ?? []).filter(
          (candidate) =>
            (candidate as { id: string }).id !== picker.interactionId,
        ),
        interaction,
      ]);
    },
  };
}

export const SWEEP_START = START;

export async function statusItem(
  fixture: Fixture,
  threadId: string,
  text = "Where it stands.",
): Promise<Item> {
  return fixture.store.createItem({ threadId, kind: "status", text });
}

export async function disposeHosts(): Promise<void> {
  for (const host of HOSTS.splice(0)) await host.harness.lifecycle.dispose();
}

export async function until<T>(
  probe: () => Promise<T | undefined>,
  attempts = 200,
): Promise<T | undefined> {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const found = await probe();
    if (found !== undefined) return found;
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
  return undefined;
}
