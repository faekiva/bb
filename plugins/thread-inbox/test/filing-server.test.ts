import {
  createFakePluginHost,
  makeThreadResponse,
} from "@get-bb/plugin-sdk/testing";
import { afterEach, describe, expect, it } from "vitest";
import plugin from "../server.js";
import type { FilingDestination } from "../src/filing/types.js";
import {
  createPluginStorageStore,
  type PluginDatabase,
} from "../src/store/plugin-storage.js";
import type { ChangelogEvent, InboxStore, Item } from "../src/store/types.js";

const itemsOf = (result: unknown) => (result as { items: Item[] }).items;
const eventsOf = (result: unknown) =>
  (result as { events: ChangelogEvent[] }).events;
const destinationsOf = (result: unknown) =>
  (
    result as {
      destinations: { itemId: string; destination: FilingDestination }[];
    }
  ).destinations;

function environment(path: string) {
  return {
    id: "env-1",
    name: "bb worktree",
    projectId: "proj-1",
    hostId: "host-1",
    path,
    additionalPaths: [],
    isGitRepo: true,
    isWorktree: true,
    branchName: "bb/thread-triage-raikou",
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
}

interface HostOptions {
  threadsFail?: boolean;
  path?: string;
  substrateDir?: string | null;
  inspect?: Record<string, unknown>;
  filed?: Record<string, unknown>;
  fail?: string;
}

interface HostFixture {
  plugin: ReturnType<typeof createFakePluginHost>;
  store: InboxStore;
  calls: () => readonly { method: string; input: unknown; hostId: string }[];
  setSettings: (values: Record<string, string | null>) => Promise<void>;
}

const hosts: { harness: { lifecycle: { dispose(): Promise<void> } } }[] = [];

async function load(options: HostOptions = {}): Promise<HostFixture> {
  const inspect = {
    workspace: { present: true, reason: null },
    repo: {
      root: "/repo",
      forge: "forgejo",
      host: "mira.example.test",
      repo: "faekiva/monorepo",
      problem: null,
    },
    substrate: {
      root: "/repo",
      plans: [{ slug: "thread-triage", nodes: ["TT1", "TT2"] }],
    },
    store: { state: "reachable", reason: null },
    ...options.inspect,
  };
  const filed = {
    taskId: "raikou",
    url: "https://mira.example.test/faekiva/monorepo/issues/7",
    ...options.filed,
  };
  const host = createFakePluginHost({
    pluginId: "thread-inbox",
    sdk: {
      threads: {
        get: async ({ threadId }: { threadId: string }) => {
          if (options.threadsFail === true) {
            throw new Error("thread not found");
          }
          return makeThreadResponse({
            id: threadId,
            projectId: "proj-1",
            title: "Migrate to Postgres",
            environmentId: "env-1",
          });
        },
        list: async () => [],
      },
      environments: {
        get: async () => environment(options.path ?? "/repo/plugins/x"),
        list: async () => [],
      },
    },
    experimental_callHostRpc: async ({ method }) => {
      if (options.fail !== undefined && method === options.fail) {
        throw new Error("the machine refused the command");
      }
      if (method === "inspect") return inspect;
      if (method === "createIssue") return { url: filed.url };
      return { taskId: filed.taskId };
    },
  });
  hosts.push(host);
  await plugin(host.bb);
  if (options.substrateDir !== undefined) {
    await host.harness.behavior.setSettings({
      workflowSubstrateDir: options.substrateDir,
    });
  }
  const store = createPluginStorageStore({
    db: host.bb.storage.database() as unknown as PluginDatabase,
  });
  return {
    plugin: host,
    store,
    calls: () => host.harness.experimental_hostRpcCalls,
    setSettings: (values) => host.harness.behavior.setSettings(values),
  };
}

afterEach(async () => {
  for (const host of hosts.splice(0)) await host.harness.lifecycle.dispose();
});

async function find(
  store: InboxStore,
  text: string,
  extra: Partial<Item> = {},
): Promise<Item> {
  return store.createItem({
    threadId: "thr-1",
    kind: "find",
    text,
    ...extra,
  });
}

function destinationOf(result: unknown, itemId: string): FilingDestination {
  const entry = destinationsOf(result).find((found) => found.itemId === itemId);
  if (entry === undefined) throw new Error("no destination for that item");
  return entry.destination;
}

describe("given an open Find whose text names a plan node", () => {
  it("then the button is offered the plan node before anything is filed", async () => {
    const host = await load();
    const item = await find(
      host.store,
      "The thread-triage TT1 gate never runs the lint step.",
    );

    const destination = destinationOf(
      await host.plugin.harness.behavior.callRpc("find_destinations", {}),
      item.id,
    );

    expect(destination).toEqual({
      kind: "plan",
      hostId: "host-1",
      root: "/repo",
      plan: "thread-triage",
      node: "TT1",
      label: "thread-triage/TT1",
    });
    expect(host.calls().map((call) => call.method)).toEqual(["inspect"]);
    expect(host.calls()[0]).toMatchObject({
      hostId: "host-1",
      input: { path: "/repo/plugins/x", substrateDir: null },
    });
    expect(
      eventsOf(await host.plugin.harness.behavior.callRpc("changelog_list", {})),
    ).toEqual([
      expect.objectContaining({ kind: "item-created", itemId: item.id }),
    ]);
    expect((await host.store.getItem(item.id))?.status).toBe("open");
  });

  it("then pressing it runs ws new for exactly that node through the host", async () => {
    const host = await load();
    const item = await find(
      host.store,
      "The thread-triage TT1 gate never runs the lint step.",
    );
    const destination = destinationOf(
      await host.plugin.harness.behavior.callRpc("find_destinations", {}),
      item.id,
    );
    if (destination.kind !== "plan") throw new Error("expected a plan node");

    const filed = (await host.plugin.harness.behavior.callRpc("find_file", {
      itemId: item.id,
      destination,
    })) as { filed: { reference: unknown; destination: unknown } };

    expect(filed.filed.reference).toEqual({ kind: "task", taskId: "raikou" });
    const fileCall = host.calls().find((call) => call.method === "createPlanTask");
    expect(fileCall).toMatchObject({
      hostId: "host-1",
      input: {
        root: "/repo",
        plan: "thread-triage",
        node: "TT1",
        title: "The thread-triage TT1 gate never runs the lint step.",
        actor: "kiva",
      },
    });
    expect(host.calls().some((call) => call.method === "createIssue")).toBe(false);

    const stored = await host.store.getItem(item.id);
    expect(stored?.status).toBe("closed");
    expect(stored?.closure).toMatchObject({
      how: "handled",
      evidence: "Filed in thread-triage/TT1 as task raikou",
    });
    const events = eventsOf(
      await host.plugin.harness.behavior.callRpc("changelog_list", {}),
    );
    expect(events.map((event) => event.kind).sort()).toEqual([
      "find-filed",
      "item-closed",
      "item-created",
    ]);
    expect(events.find((event) => event.kind === "find-filed")).toMatchObject({
      threadId: "thr-1",
      itemId: item.id,
      reason: "Filed in thread-triage/TT1 as task raikou",
    });
    expect(
      itemsOf(await host.plugin.harness.behavior.callRpc("items_list", {})),
    ).toEqual([]);
    expect(host.plugin.harness.realtimeSignals).toContainEqual({
      channel: "thread-inbox",
      payload: { changed: "items" },
    });
  });
});

describe("given an open Find that names no plan", () => {
  it("then it is filed as a store task in no plan, not through ws", async () => {
    const host = await load();
    const item = await find(host.store, "The inbox badge count is wrong.");

    const destination = destinationOf(
      await host.plugin.harness.behavior.callRpc("find_destinations", {}),
      item.id,
    );
    expect(destination).toEqual({
      kind: "no-plan",
      hostId: "host-1",
      root: "/repo",
      label: "no plan",
    });

    await host.plugin.harness.behavior.callRpc("find_file", {
      itemId: item.id,
      destination,
    });

    expect(
      host.calls().find((call) => call.method === "createStoreTask"),
    ).toMatchObject({
      input: { root: "/repo", title: "The inbox badge count is wrong.", actor: "kiva" },
    });
    expect(host.calls().some((call) => call.method === "createPlanTask")).toBe(false);
    expect((await host.store.getItem(item.id))?.closure).toMatchObject({
      evidence: "Filed as task raikou, in no plan",
    });
  });
});

describe("given the workflow store is unreachable", () => {
  const unreachable = {
    store: {
      state: "unreachable",
      reason: "store UNREACHABLE over ws-store.tailnet.ts.net",
    },
  };

  it("then the destination is a forge issue named on the thread's repo", async () => {
    const host = await load({ inspect: unreachable });
    const item = await find(host.store, "The crash dialog shows a stack trace.");

    expect(
      destinationOf(
        await host.plugin.harness.behavior.callRpc("find_destinations", {}),
        item.id,
      ),
    ).toEqual({
      kind: "forge",
      hostId: "host-1",
      path: "/repo/plugins/x",
      forge: "forgejo",
      host: "mira.example.test",
      repo: "faekiva/monorepo",
      because: "store UNREACHABLE over ws-store.tailnet.ts.net",
      label: "Forgejo issue on mira.example.test/faekiva/monorepo",
    });
  });

  it("then pressing it opens the issue and records the URL", async () => {
    const host = await load({ inspect: unreachable });
    const item = await find(host.store, "The crash dialog shows a stack trace.");
    const destination = destinationOf(
      await host.plugin.harness.behavior.callRpc("find_destinations", {}),
      item.id,
    );
    if (destination.kind !== "forge") throw new Error("expected a forge issue");

    await host.plugin.harness.behavior.callRpc("find_file", {
      itemId: item.id,
      destination,
    });

    expect(host.calls().find((call) => call.method === "createIssue")).toMatchObject({
      hostId: "host-1",
      input: {
        path: "/repo/plugins/x",
        forge: "forgejo",
        host: "mira.example.test",
        repo: "faekiva/monorepo",
        title: "The crash dialog shows a stack trace.",
      },
    });
    expect(host.calls().some((call) => call.method === "createPlanTask")).toBe(false);
    expect((await host.store.getItem(item.id))?.closure).toMatchObject({
      evidence:
        "Filed as a Forgejo issue: https://mira.example.test/faekiva/monorepo/issues/7",
    });
  });

  it("then a reachable store is never named as a forge issue", async () => {
    const host = await load();
    const item = await find(host.store, "The inbox badge count is wrong.");

    expect(
      destinationOf(
        await host.plugin.harness.behavior.callRpc("find_destinations", {}),
        item.id,
      ).kind,
    ).toBe("no-plan");
  });

  it("then a store whose reachability is unknown offers no destination at all", async () => {
    const host = await load({
      inspect: { store: { state: "unknown", reason: "kubectl not found" } },
    });
    const item = await find(host.store, "The inbox badge count is wrong.");

    expect(
      destinationOf(
        await host.plugin.harness.behavior.callRpc("find_destinations", {}),
        item.id,
      ),
    ).toEqual({
      kind: "unavailable",
      reason: "cannot tell where to file it: kubectl not found",
    });
  });
});

describe("given a workspace with no workflow-substrate checkout", () => {
  it("then no forge issue is offered and the button names the setting", async () => {
    const reason =
      "no workflow-substrate checkout was found from /repo/plugins/x; set the Workflow-substrate checkout setting";
    const host = await load({
      inspect: {
        substrate: null,
        store: { state: "unknown", reason },
      },
    });
    const item = await find(host.store, "The inbox badge count is wrong.");

    const destination = destinationOf(
      await host.plugin.harness.behavior.callRpc("find_destinations", {}),
      item.id,
    );

    expect(destination).toEqual({
      kind: "unavailable",
      reason: `cannot tell where to file it: ${reason}`,
    });
    expect(host.calls().map((call) => call.method)).toEqual(["inspect"]);
  });
});

describe("given a workspace with no inspectable checkout", () => {
  it("then an unreachable host call leaves the Find unfilable and visible", async () => {
    const host = await load({ fail: "inspect" });
    const item = await find(host.store, "The inbox badge count is wrong.");

    const destination = destinationOf(
      await host.plugin.harness.behavior.callRpc("find_destinations", {}),
      item.id,
    );

    if (destination.kind !== "unavailable") throw new Error("expected no destination");
    expect(destination.reason).toContain("the machine refused the command");
    expect(
      host.plugin.harness.logEntries.some((entry) =>
        entry.message.includes("could not inspect"),
      ),
    ).toBe(true);
  });
});

describe("given a thread whose workspace cannot be read", () => {
  it("then the Find says why it cannot be filed instead of failing the pane", async () => {
    const host = await load({ threadsFail: true });
    const item = await find(host.store, "The inbox badge count is wrong.");

    const destination = destinationOf(
      await host.plugin.harness.behavior.callRpc("find_destinations", {}),
      item.id,
    );

    if (destination.kind !== "unavailable") throw new Error("expected no destination");
    expect(destination.reason).toBe("thread not found");
    expect(
      host.plugin.harness.logEntries.some((entry) =>
        entry.message.includes("could not read thr-1's workspace"),
      ),
    ).toBe(true);
    expect(host.calls()).toEqual([]);
  });
});

describe("given a filing that the machine refuses", () => {
  it("then nothing is recorded and the Find stays open", async () => {
    const host = await load({ fail: "createPlanTask" });
    const item = await find(
      host.store,
      "The thread-triage TT1 gate never runs the lint step.",
    );
    const destination = destinationOf(
      await host.plugin.harness.behavior.callRpc("find_destinations", {}),
      item.id,
    );

    await expect(
      host.plugin.harness.behavior.callRpc("find_file", {
        itemId: item.id,
        destination,
      }),
    ).rejects.toThrow(/nothing was filed: the machine refused the command/u);

    expect((await host.store.getItem(item.id))?.status).toBe("open");
    expect(
      eventsOf(await host.plugin.harness.behavior.callRpc("changelog_list", {})),
    ).toEqual([
      expect.objectContaining({ kind: "item-created", itemId: item.id }),
    ]);
    expect(
      host.plugin.harness.logEntries.some((entry) =>
        entry.message.includes("could not file"),
      ),
    ).toBe(true);
  });
});

describe("given a Find that is not fileable any more", () => {
  it("then a closed Find refuses the press instead of filing it twice", async () => {
    const host = await load();
    const item = await find(
      host.store,
      "The thread-triage TT1 gate never runs the lint step.",
    );
    const destination = destinationOf(
      await host.plugin.harness.behavior.callRpc("find_destinations", {}),
      item.id,
    );
    await host.store.closeItem(item.id, { how: "answered", evidence: "settled" });

    await expect(
      host.plugin.harness.behavior.callRpc("find_file", {
        itemId: item.id,
        destination,
      }),
    ).rejects.toThrow(/already closed/u);
    expect(
      host.calls().some((call) => call.method.startsWith("create")),
    ).toBe(false);
  });

  it("then an Ask is never filed, even if a destination is handed in", async () => {
    const host = await load();
    const ask = await host.store.createItem({
      threadId: "thr-1",
      kind: "ask",
      text: "Which database should this use?",
    });

    await expect(
      host.plugin.harness.behavior.callRpc("find_file", {
        itemId: ask.id,
        destination: {
          kind: "no-plan",
          hostId: "host-1",
          root: "/repo",
          label: "no plan",
        },
      }),
    ).rejects.toThrow(/only a Find can be filed/u);
    expect(
      host.calls().some((call) => call.method.startsWith("create")),
    ).toBe(false);
  });

  it("then only Finds are offered destinations", async () => {
    const host = await load();
    await host.store.createItem({
      threadId: "thr-1",
      kind: "offer",
      text: "I can also tidy the deployment docs.",
    });

    expect(
      destinationsOf(
        await host.plugin.harness.behavior.callRpc("find_destinations", {}),
      ),
    ).toEqual([]);
  });
});

describe("given two Finds in one thread", () => {
  it("then the workspace is inspected once for both", async () => {
    const host = await load();
    await find(host.store, "The inbox badge count is wrong.");
    await find(host.store, "thread-triage TT2 has no gate.");

    const destinations = destinationsOf(
      await host.plugin.harness.behavior.callRpc("find_destinations", {}),
    );

    expect(destinations.map((entry) => entry.destination.kind).sort()).toEqual([
      "no-plan",
      "plan",
    ]);
    expect(host.calls().filter((call) => call.method === "inspect")).toHaveLength(1);
  });
});

describe("given the workflow-substrate checkout setting", () => {
  it("then it is passed to the inspection so plans are read from there", async () => {
    const host = await load({ substrateDir: "/home/kiva/code/monorepo" });
    await find(host.store, "The inbox badge count is wrong.");

    await host.plugin.harness.behavior.callRpc("find_destinations", {});

    expect(host.calls()[0]).toMatchObject({
      method: "inspect",
      input: { substrateDir: "/home/kiva/code/monorepo" },
    });
  });
});
