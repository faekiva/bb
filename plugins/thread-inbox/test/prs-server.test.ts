import {
  createFakePluginHost,
  makeThreadResponse,
} from "@get-bb/plugin-sdk/testing";
import { afterEach, describe, expect, it } from "vitest";
import plugin from "../server.js";
import type { PrObservation } from "../src/prs/types.js";
import {
  createPluginStorageStore,
  type PluginDatabase,
} from "../src/store/plugin-storage.js";
import type { ChangelogEvent, InboxStore, Item } from "../src/store/types.js";
import {
  blockedObservation,
  observation,
  waitingObservation,
} from "./prs-fixtures.js";

const itemsOf = (result: unknown) => (result as { items: Item[] }).items;
const eventsOf = (result: unknown) =>
  (result as { events: ChangelogEvent[] }).events;

interface Threads {
  readonly threadId: string;
  readonly title: string;
  readonly environmentId: string;
  readonly branch: string;
  readonly defaultBranch: string;
}

const THREADS: readonly Threads[] = [
  {
    threadId: "thr-forgejo",
    title: "Thread inbox PRs",
    environmentId: "env-forgejo",
    branch: "bb/thread-triage-entei",
    defaultBranch: "main",
  },
  {
    threadId: "thr-github",
    title: "Fix the fork gate",
    environmentId: "env-github",
    branch: "fix/github-prs",
    defaultBranch: "main",
  },
  {
    threadId: "thr-main",
    title: "Checkout on main",
    environmentId: "env-main",
    branch: "main",
    defaultBranch: "main",
  },
];

function environment(thread: Threads, branch: string) {
  return {
    id: thread.environmentId,
    name: "bb worktree",
    projectId: "proj-1",
    hostId: "host-1",
    path: `/repo/${thread.threadId}`,
    additionalPaths: [],
    isGitRepo: true,
    isWorktree: true,
    branchName: branch,
    baseBranch: thread.defaultBranch,
    defaultBranch: thread.defaultBranch,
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
}

interface Setup {
  observations: Record<string, PrObservation | null>;
  problems: Record<string, string>;
  byNumber: Record<number, PrObservation | null>;
  numberProblems: Record<number, string>;
}

interface Fixture {
  plugin: ReturnType<typeof createFakePluginHost>;
  store: InboxStore;
  setup: Setup;
  setBranches(branches: Record<string, string>): void;
  rpc<T>(method: string, input: unknown): Promise<T>;
  hostCalls(): readonly { method: string; input: unknown; hostId: string }[];
  forkCalls(): unknown[][];
}

const hosts: { harness: { lifecycle: { dispose(): Promise<void> } } }[] = [];

async function load(): Promise<Fixture> {
  const setup: Setup = {
    observations: {
      "bb/thread-triage-entei": blockedObservation(),
      "fix/github-prs": observation({
        forge: "github",
        host: "github.com",
        repo: "faekiva/bb",
        number: 21,
        url: "https://github.com/faekiva/bb/pull/21",
        title: "Thread inbox PRs",
        branch: "fix/github-prs",
        baseBranch: "main",
      }),
    },
    problems: {},
    byNumber: {},
    numberProblems: {},
  };
  const branchOverrides: Record<string, string> = {};
  const branchFor = (thread: Threads): string =>
    branchOverrides[thread.threadId] ?? thread.branch;
  const host = createFakePluginHost({
    pluginId: "thread-inbox",
    sdk: {
      threads: {
        get: async ({ threadId }: { threadId: string }) => {
          const thread = THREADS.find((found) => found.threadId === threadId);
          return makeThreadResponse({
            id: threadId,
            projectId: "proj-1",
            title: thread?.title ?? threadId,
            environmentId: thread?.environmentId ?? null,
          });
        },
        list: async () =>
          THREADS.map((thread) =>
            makeThreadResponse({
              id: thread.threadId,
              projectId: "proj-1",
              title: thread.title,
              environmentId: thread.environmentId,
            }),
          ),
        fork: async () => makeThreadResponse({ id: "thr-child-1" }),
      },
      environments: {
        get: async ({ environmentId }: { environmentId: string }) => {
          const thread = THREADS.find(
            (found) => found.environmentId === environmentId,
          );
          if (thread === undefined) throw new Error("no such environment");
          return environment(thread, branchFor(thread));
        },
        list: async () => [],
      },
    },
    experimental_callHostRpc: async ({ method, input }) => {
      if (method !== "observePullRequests") return {};
      const { targets } = input as {
        targets: readonly { path: string; branch: string; number?: number }[];
      };
      return {
        results: targets.map((target) =>
          target.number === undefined
            ? {
                path: target.path,
                branch: target.branch,
                number: null,
                pr: setup.observations[target.branch] ?? null,
                problem: setup.problems[target.branch] ?? null,
              }
            : {
                path: target.path,
                branch: target.branch,
                number: target.number,
                pr: setup.byNumber[target.number] ?? null,
                problem: setup.numberProblems[target.number] ?? null,
              },
        ),
      };
    },
  });
  hosts.push(host);
  await plugin(host.bb);
  const store = createPluginStorageStore({
    db: host.bb.storage.database() as unknown as PluginDatabase,
  });
  return {
    plugin: host,
    store,
    setup,
    setBranches: (branches) => {
      Object.assign(branchOverrides, branches);
    },
    rpc: <T>(method: string, input: unknown) =>
      host.harness.behavior.callRpc(method, input) as Promise<T>,
    hostCalls: () => host.harness.experimental_hostRpcCalls,
    forkCalls: () => host.harness.sdk.callsTo("threads.fork"),
  };
}

interface Listed {
  pullRequests: {
    itemId: string;
    threadId: string;
    phase: string;
    reasons: string[];
    actions: { action: string; enabled: boolean; hint: string }[];
    pullRequest: { number: number; url: string };
  }[];
  problems: { threadId: string; problem: string }[];
  checkedAt: string;
}

afterEach(async () => {
  for (const host of hosts.splice(0)) await host.harness.lifecycle.dispose();
});

describe("given open threads whose branches have pull requests on both forges", () => {
  it("then every open thread's branch is checked, a main checkout is not", async () => {
    const host = await load();

    await host.rpc("prs_list", { refresh: true });

    const calls = host
      .hostCalls()
      .filter((call) => call.method === "observePullRequests");
    expect(calls.length).toBeGreaterThan(0);
    for (const call of calls) {
      const input = call.input as {
        targets: readonly { path: string; branch: string }[];
      };
      expect(input.targets.map((target) => target.branch).sort()).toEqual([
        "bb/thread-triage-entei",
        "fix/github-prs",
      ]);
      expect(call.hostId).toBe("host-1");
    }
    expect(JSON.stringify(calls)).not.toContain("token");
  });

  it("then each pull request is marked blocked or ready with what stops it", async () => {
    const host = await load();

    const listed = await host.rpc<Listed>("prs_list", { refresh: true });

    expect(
      listed.pullRequests.map((entry) => [entry.threadId, entry.phase]).sort(),
    ).toEqual([
      ["thr-forgejo", "blocked"],
      ["thr-github", "ready"],
    ]);
    const blocked = listed.pullRequests.find(
      (entry) => entry.threadId === "thr-forgejo",
    );
    expect(blocked?.reasons).toEqual([
      "conflicts with main",
      "1 check is failing (lint)",
    ]);
    expect(blocked?.actions.map((action) => action.action)).toEqual([
      "fix-check",
      "resolve-conflicts",
      "land",
    ]);
    expect(blocked?.pullRequest.url).toBe(
      "https://mira.example.test/faekiva/monorepo/pulls/12",
    );
    expect(typeof listed.checkedAt).toBe("string");
  });

  it("then the PR items land in the inbox with their forge and state", async () => {
    const host = await load();
    await host.rpc("prs_list", { refresh: true });

    const items = itemsOf(await host.rpc("items_list", { kinds: ["pr"] }));

    expect(items).toHaveLength(2);
    expect(items.map((item) => item.text).sort()).toEqual([
      "PR #12 on Forgejo: Add the PRs tab",
      "PR #21 on GitHub: Thread inbox PRs",
    ]);
    expect(items[0]?.pullRequest).toMatchObject({
      forge: "forgejo",
      number: 12,
      branch: "bb/thread-triage-entei",
    });
    expect(items[0]?.detail).toBe(
      "Blocked: conflicts with main; 1 check is failing (lint).",
    );
  });

  it("then refreshing again does not duplicate the PR items or their events", async () => {
    const host = await load();
    await host.rpc("prs_list", { refresh: true });
    const before = itemsOf(await host.rpc("items_list", { kinds: ["pr"] }));
    const eventsBefore = eventsOf(await host.rpc("changelog_list", {}));

    await host.rpc("prs_list", { refresh: true });

    const after = itemsOf(await host.rpc("items_list", {}));
    expect(after).toHaveLength(before.length);
    expect(after.map((item) => item.id).sort()).toEqual(
      before.map((item) => item.id).sort(),
    );
    expect(eventsOf(await host.rpc("changelog_list", {}))).toEqual(
      eventsBefore,
    );
  });
});

describe("given a pull request that got merged", () => {
  it("then its item closes with pr-merged evidence in the changelog", async () => {
    const host = await load();
    await host.rpc("prs_list", { refresh: true });
    host.setup.observations["bb/thread-triage-entei"] = observation({
      state: "merged",
    });

    await host.rpc("prs_list", { refresh: true });

    const open = itemsOf(await host.rpc("items_list", { kinds: ["pr"] }));
    expect(open.map((item) => item.pullRequest?.number)).toEqual([21]);
    const events = eventsOf(await host.rpc("changelog_list", {}));
    const merged = events.find((event) => event.kind === "pr-merged");
    expect(merged).toMatchObject({
      threadId: "thr-forgejo",
      reason:
        "PR #12 merged: Add the PRs tab (https://mira.example.test/faekiva/monorepo/pulls/12)",
    });
  });
});

describe("given a thread whose checks could not be read", () => {
  it("then the problem is reported without a pull request or an item", async () => {
    const host = await load();
    host.setup.observations["fix/github-prs"] = null;
    host.setup.problems["fix/github-prs"] =
      "GitHub CLI could not list the pull requests for fix/github-prs";

    const listed = await host.rpc<Listed>("prs_list", { refresh: true });

    expect(listed.problems).toContainEqual({
      threadId: "thr-github",
      problem: "GitHub CLI could not list the pull requests for fix/github-prs",
    });
    expect(
      itemsOf(await host.rpc("items_list", { kinds: ["pr"] })).map(
        (item) => item.threadId,
      ),
    ).toEqual(["thr-forgejo"]);
  });
});

describe("given a waiting pull request", () => {
  it("then it is listed under waiting with the checks it waits on", async () => {
    const host = await load();
    host.setup.observations["bb/thread-triage-entei"] = waitingObservation();

    const listed = await host.rpc<Listed>("prs_list", { refresh: true });

    const entry = listed.pullRequests.find(
      (found) => found.threadId === "thr-forgejo",
    );
    expect(entry?.phase).toBe("waiting");
    expect(entry?.reasons).toEqual([
      "waiting on 2 checks (lint, unit)",
      "waiting on a required review",
    ]);
    expect(
      entry?.actions.find((action) => action.action === "land")?.enabled,
    ).toBe(true);
  });
});

describe("given the user presses Land on a PR item", () => {
  it("then nothing is forked before the press, and one child starts from the thread on it", async () => {
    const host = await load();
    const listed = await host.rpc<Listed>("prs_list", { refresh: true });
    await host.rpc("items_list", {});
    const entry = listed.pullRequests.find(
      (found) => found.threadId === "thr-forgejo",
    );
    if (entry === undefined) throw new Error("no blocked PR entry");

    expect(host.forkCalls()).toEqual([]);

    const started = await host.rpc<{ childThreadId: string }>("pr_action", {
      itemId: entry.itemId,
      action: "land",
    });

    expect(started.childThreadId).toBe("thr-child-1");
    const forks = host.forkCalls();
    expect(forks).toHaveLength(1);
    const request = forks[0]?.[0] as {
      sourceThreadId: string;
      input: { type: string; text: string }[];
    };
    expect(request.sourceThreadId).toBe("thr-forgejo");
    const text = request.input[0]?.text ?? "";
    expect(text).toContain("Land pull request #12 on Forgejo");
    expect(text).toContain(
      "https://mira.example.test/faekiva/monorepo/pulls/12",
    );
    expect(text).toContain("Branch: bb/thread-triage-entei into main");
    expect(text).toContain("Checkout: /repo/thr-forgejo");
    expect(text).toContain("From thread: Thread inbox PRs (thr-forgejo)");

    expect(
      eventsOf(await host.rpc("changelog_list", { kinds: ["child-started"] })),
    ).toMatchObject([
      {
        threadId: "thr-forgejo",
        itemId: entry.itemId,
        reason:
          "Started child thread thr-child-1 to land pull request #12 on Forgejo (mira.example.test/faekiva/monorepo)",
      },
    ]);
    expect(host.plugin.harness.realtimeSignals).toContainEqual({
      channel: "thread-inbox",
      payload: { changed: "items" },
    });
  });

  it("then an extraction-owned item without a PR cannot be acted on", async () => {
    const host = await load();
    const item = await host.store.createItem({
      threadId: "thr-forgejo",
      kind: "pr",
      text: "Mentioned #12 in passing.",
    });

    await expect(
      host.rpc("pr_action", { itemId: item.id, action: "land" }),
    ).rejects.toThrow(/only a pull request item/u);
    expect(host.forkCalls()).toEqual([]);
  });
});

describe("given a pull request that merged after the checkout moved to main", () => {
  it("then the stored pull request is re-read by its own branch and its item closes", async () => {
    const host = await load();
    await host.rpc("prs_list", { refresh: true });
    host.setBranches({ "thr-forgejo": "main" });
    host.setup.byNumber[12] = observation({ state: "merged" });

    const listed = await host.rpc<Listed>("prs_list", { refresh: true });

    expect(listed.pullRequests.map((entry) => entry.threadId)).toEqual([
      "thr-github",
    ]);
    expect(
      itemsOf(await host.rpc("items_list", { kinds: ["pr"] })).map(
        (item) => item.pullRequest?.number,
      ),
    ).toEqual([21]);
    expect(
      eventsOf(await host.rpc("changelog_list", { kinds: ["pr-merged"] })),
    ).toMatchObject([
      {
        threadId: "thr-forgejo",
        reason:
          "PR #12 merged: Add the PRs tab (https://mira.example.test/faekiva/monorepo/pulls/12)",
      },
    ]);
  });

  it("then a checkout it moved to another branch still gets its stored PR read and closed", async () => {
    const host = await load();
    await host.rpc("prs_list", { refresh: true });
    host.setBranches({ "thr-forgejo": "another/branch" });
    host.setup.byNumber[12] = observation({ state: "closed" });

    await host.rpc("prs_list", { refresh: true });

    const observed = host
      .hostCalls()
      .filter((call) => call.method === "observePullRequests")
      .flatMap((call) => {
        const input = call.input as {
          targets: readonly { path: string; branch: string }[];
        };
        return input.targets.map((target) => target.branch);
      });
    expect(observed).toContain("bb/thread-triage-entei");
    expect(observed).toContain("another/branch");
    const closed = await host.store.listItems({ threadId: "thr-forgejo" });
    expect(closed).toEqual([]);
    expect(
      eventsOf(await host.rpc("changelog_list", { kinds: ["pr-merged"] })),
    ).toEqual([]);
    expect(
      eventsOf(await host.rpc("changelog_list", { kinds: ["item-closed"] })),
    ).toMatchObject([
      {
        threadId: "thr-forgejo",
        reason: "PR #12 was closed without merging: Add the PRs tab",
      },
    ]);
  });

  it("then a forge error on the stored branch leaves the item open, not merged", async () => {
    const host = await load();
    await host.rpc("prs_list", { refresh: true });
    host.setBranches({ "thr-forgejo": "main" });
    host.setup.observations["bb/thread-triage-entei"] = null;
    host.setup.numberProblems[12] =
      "Forgejo refused the pull request list (HTTP 503)";

    const listed = await host.rpc<Listed>("prs_list", { refresh: true });

    expect(listed.problems).toContainEqual({
      threadId: "thr-forgejo",
      problem: "Forgejo refused the pull request list (HTTP 503)",
    });
    expect(
      itemsOf(await host.rpc("items_list", { kinds: ["pr"] })).map(
        (item) => item.pullRequest?.number,
      ),
    ).toEqual([12, 21]);
    expect(
      eventsOf(await host.rpc("changelog_list", { kinds: ["pr-merged"] })),
    ).toEqual([]);
  });
});

describe("given a shelved thread whose pull request is already linked", () => {
  it("then shelving stops its workspace and forge reads and keeps it off the tab", async () => {
    const host = await load();
    await host.rpc("prs_list", { refresh: true });
    await host.store.appendEvent({
      kind: "thread-shelved",
      threadId: "thr-forgejo",
      reason: "parked the migration",
    });
    host.setup.byNumber[12] = observation({ state: "merged" });
    const hostCallsBefore = host.hostCalls().length;
    const workspaceCallsBefore =
      host.plugin.harness.sdk.callsTo("environments.get").length;

    const listed = await host.rpc<Listed>("prs_list", { refresh: true });

    expect(listed.pullRequests.map((entry) => entry.threadId)).toEqual([
      "thr-github",
    ]);
    const newCalls = host
      .hostCalls()
      .slice(hostCallsBefore)
      .filter((call) => call.method === "observePullRequests");
    const targets = newCalls.flatMap(
      (call) =>
        (
          call.input as {
            targets: readonly { path: string; number?: number }[];
          }
        ).targets,
    );
    expect(targets.map((target) => target.path)).not.toContain(
      "/repo/thr-forgejo",
    );
    expect(targets.map((target) => target.number)).not.toContain(12);
    const workspaceCalls = host.plugin.harness.sdk
      .callsTo("environments.get")
      .slice(workspaceCallsBefore)
      .flatMap((args) => (args[0] as { environmentId: string }).environmentId);
    expect(workspaceCalls).not.toContain("env-forgejo");
    expect(
      itemsOf(await host.rpc("items_list", { kinds: ["pr"] })).map(
        (item) => item.pullRequest?.number,
      ),
    ).toEqual([12, 21]);
    expect(
      eventsOf(await host.rpc("changelog_list", { kinds: ["pr-merged"] })),
    ).toEqual([]);
  });

  it("then unshelving it reads the stored PR again and a merge closes it", async () => {
    const host = await load();
    await host.rpc("prs_list", { refresh: true });
    await host.store.appendEvent({
      kind: "thread-shelved",
      threadId: "thr-forgejo",
      reason: "parked the migration",
    });
    host.setup.byNumber[12] = observation({ state: "merged" });
    await host.rpc("prs_list", { refresh: true });
    await host.store.appendEvent({
      kind: "thread-unshelved",
      threadId: "thr-forgejo",
      reason: "picking it back up",
    });
    host.setBranches({ "thr-forgejo": "main" });

    const listed = await host.rpc<Listed>("prs_list", { refresh: true });

    expect(
      listed.pullRequests.map((entry) => [
        entry.threadId,
        entry.pullRequest.number,
      ]),
    ).toContainEqual(["thr-github", 21]);
    expect(
      itemsOf(await host.rpc("items_list", { kinds: ["pr"] })).map(
        (item) => item.pullRequest?.number,
      ),
    ).toEqual([21]);
    expect(
      eventsOf(await host.rpc("changelog_list", { kinds: ["pr-merged"] })),
    ).toMatchObject([
      {
        threadId: "thr-forgejo",
        reason:
          "PR #12 merged: Add the PRs tab (https://mira.example.test/faekiva/monorepo/pulls/12)",
      },
    ]);
  });
});

describe("given a reused branch whose stored pull request merged under a newer one", () => {
  it("then the stored #12 closes with pr-merged while the open #13 stays open", async () => {
    const host = await load();
    await host.rpc("prs_list", { refresh: true });
    host.setup.observations["bb/thread-triage-entei"] = observation({
      number: 13,
      url: "https://mira.example.test/faekiva/monorepo/pulls/13",
      title: "Newer PR on the same branch",
    });
    host.setup.byNumber[12] = observation({ state: "merged" });

    const listed = await host.rpc<Listed>("prs_list", { refresh: true });

    expect(
      listed.pullRequests.map((entry) => [
        entry.threadId,
        entry.pullRequest.number,
      ]),
    ).toContainEqual(["thr-forgejo", 13]);
    const forgejoItems = itemsOf(
      await host.rpc("items_list", { kinds: ["pr"] }),
    ).filter((item) => item.threadId === "thr-forgejo");
    expect(forgejoItems.map((item) => item.pullRequest?.number)).toEqual([13]);
    expect(
      eventsOf(await host.rpc("changelog_list", { kinds: ["pr-merged"] })),
    ).toMatchObject([
      {
        threadId: "thr-forgejo",
        reason:
          "PR #12 merged: Add the PRs tab (https://mira.example.test/faekiva/monorepo/pulls/12)",
      },
    ]);
    const identityReads = host
      .hostCalls()
      .filter((call) => call.method === "observePullRequests")
      .flatMap(
        (call) =>
          (
            call.input as {
              targets: readonly { number?: number }[];
            }
          ).targets,
      )
      .map((target) => target.number);
    expect(identityReads).toContain(12);
  });

  it("then a stored number the forge no longer answers for is not read as merged", async () => {
    const host = await load();
    await host.rpc("prs_list", { refresh: true });
    host.setup.observations["bb/thread-triage-entei"] = null;
    host.setup.byNumber[12] = null;

    await host.rpc("prs_list", { refresh: true });

    expect(
      itemsOf(await host.rpc("items_list", { kinds: ["pr"] })).map(
        (item) => item.pullRequest?.number,
      ),
    ).toContain(12);
    expect(
      eventsOf(await host.rpc("changelog_list", { kinds: ["pr-merged"] })),
    ).toEqual([]);
  });
});
