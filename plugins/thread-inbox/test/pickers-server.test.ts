import {
  createFakePluginHost,
  makeThreadResponse,
} from "@get-bb/plugin-sdk/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import plugin from "../server.js";
import {
  createPluginStorageStore,
  type PluginDatabase,
} from "../src/store/plugin-storage.js";
import type { ChangelogEvent, InboxStore, Item } from "../src/store/types.js";
import {
  askUserQuestionInteraction,
  DATABASE_QUESTION,
  type PickerSpec,
} from "./picker-fixtures.js";
import { modelJson } from "./fixtures.js";

const itemsOf = (result: unknown) => (result as { items: Item[] }).items;
const eventsOf = (result: unknown) =>
  (result as { events: ChangelogEvent[] }).events;

interface Spec {
  id: string;
  title?: string;
  parentThreadId?: string | null;
  visibility?: "visible" | "hidden";
  originPluginId?: string | null;
  archivedAt?: number | null;
  pickers?: PickerSpec[];
  reply?: string | null;
  modelReplies?: string[];
}

interface Pushes {
  to: string;
}

const hosts: ReturnType<typeof createFakePluginHost>[] = [];

async function load(specs: Spec[]) {
  const pushes: Pushes[] = [];
  const modelReplies = specs.flatMap((spec) => spec.modelReplies ?? []);
  const pending = new Map<string, unknown[]>();
  const settled = new Map<string, unknown[]>();
  const seedPickers = (): void => {
    pending.clear();
    settled.clear();
    for (const spec of specs) {
      const interactions = (spec.pickers ?? []).map((picker) =>
        askUserQuestionInteraction({ ...picker, threadId: spec.id }),
      );
      pending.set(
        spec.id,
        interactions.filter(
          (interaction) => (interaction as { status: string }).status === "pending",
        ),
      );
      settled.set(spec.id, interactions);
    }
  };
  seedPickers();

  const byId = (threadId: string): Spec | undefined =>
    specs.find((spec) => spec.id === threadId);

  const threadOf = (spec: Spec) =>
    makeThreadResponse({
      id: spec.id,
      projectId: "proj-1",
      title: spec.title ?? spec.id,
      titleFallback: null,
      status: "idle",
      parentThreadId: spec.parentThreadId ?? null,
      archivedAt: spec.archivedAt ?? null,
      visibility: spec.visibility ?? "visible",
      originPluginId: spec.originPluginId ?? null,
      runtime: { displayStatus: "idle", failure: null },
    });

  let workers = 0;

  const host = createFakePluginHost({
    pluginId: "thread-inbox",
    sdk: {
      threads: {
        list: async () => specs.map(threadOf),
        get: async ({ threadId }: { threadId: string }) => {
          const spec = byId(threadId);
          if (spec === undefined) throw new Error(`no thread ${threadId}`);
          return threadOf(spec);
        },
        interactions: {
          list: async ({ threadId }: { threadId: string }) =>
            pending.get(threadId) ?? [],
          get: async ({
            threadId,
            interactionId,
          }: {
            threadId: string;
            interactionId: string;
          }) => {
            const found = (settled.get(threadId) ?? []).find(
              (candidate) =>
                (candidate as { id: string }).id === interactionId,
            );
            if (found === undefined) throw new Error("no such interaction");
            return found;
          },
        },
        output: async ({ threadId }: { threadId: string }) => {
          if (threadId.startsWith("thr-worker")) {
            return { output: modelReplies.shift() ?? null };
          }
          return { output: byId(threadId)?.reply ?? null };
        },
        spawn: async () => ({ id: `thr-worker-${String(++workers)}` }),
        wait: async ({ threadId }: { threadId: string }) => ({
          matched: true,
          target: { kind: "status" },
          thread: makeThreadResponse({ id: threadId, status: "idle" }),
          threadId,
        }),
        send: async () => ({
          ok: true,
          delivery: "sent",
          messageSequence: 1,
        }),
        fork: async () => makeThreadResponse({ id: "thr-child" }),
        archive: async ({ threadId }: { threadId: string }) =>
          makeThreadResponse({ id: threadId, archivedAt: Date.now() }),
        unarchive: async ({ threadId }: { threadId: string }) =>
          makeThreadResponse({ id: threadId }),
        stop: async () => ({ ok: true }),
        search: async () => ({
          active: { total: 0, totalCapped: false, results: [] },
          archived: { total: 0, totalCapped: false, results: [] },
        }),
      },
      plugins: {
        callRpc: async (args: { pluginId: string }) => {
          pushes.push({ to: args.pluginId });
          return { ok: true as const, channels: ["web" as const] };
        },
      },
    },
    experimental_callHostRpc: async () => ({}),
  });
  hosts.push(host);
  await plugin(host.bb);

  const store: InboxStore = createPluginStorageStore({
    db: host.bb.storage.database() as unknown as PluginDatabase,
  });

  const settle = (spec: PickerSpec, overrides: Partial<PickerSpec>): void => {
    const threadId = spec.threadId ?? "thr-1";
    const interaction = askUserQuestionInteraction({
      ...spec,
      ...overrides,
      threadId,
    });
    pending.set(
      threadId,
      (pending.get(threadId) ?? []).filter(
        (candidate) =>
          (candidate as { id: string }).id !== spec.interactionId,
      ),
    );
    settled.set(threadId, [
      ...(settled.get(threadId) ?? []).filter(
        (candidate) =>
          (candidate as { id: string }).id !== spec.interactionId,
      ),
      interaction,
    ]);
  };

  const emitIdle = async (threadId: string, lastAssistantText: string | null) => {
    const spec = byId(threadId);
    return await host.harness.behavior.emitThreadEvent("thread.idle", {
      thread: spec === undefined ? makeThreadResponse({ id: threadId }) : threadOf(spec),
      lastAssistantText,
    });
  };

  const emitActive = async (threadId: string) => {
    const spec = byId(threadId);
    return await host.harness.behavior.emitThreadEvent("thread.active", {
      thread:
        spec === undefined ? makeThreadResponse({ id: threadId }) : threadOf(spec),
    });
  };

  const emitPending = async (threadId: string, picker: PickerSpec) => {
    const interaction = askUserQuestionInteraction({
      ...picker,
      threadId,
    });
    pending.set(threadId, [
      ...(pending.get(threadId) ?? []).filter(
        (candidate) =>
          (candidate as { id: string }).id !== picker.interactionId,
      ),
      interaction,
    ]);
    settled.set(threadId, [
      ...(settled.get(threadId) ?? []).filter(
        (candidate) =>
          (candidate as { id: string }).id !== picker.interactionId,
      ),
      interaction,
    ]);
    const spec = byId(threadId);
    return await host.harness.behavior.emitThreadEvent("interaction.pending", {
      thread: spec === undefined ? makeThreadResponse({ id: threadId }) : threadOf(spec),
      interaction: interaction as never,
    });
  };

  return {
    host,
    harness: host.harness,
    store,
    pushes,
    settle,
    emitActive,
    emitIdle,
    emitPending,
    openItems: async () =>
      itemsOf(await host.harness.behavior.callRpc("items_list", {})),
    allItems: async (query: Record<string, unknown> = {}) =>
      itemsOf(
        await host.harness.behavior.callRpc("items_list", {
          status: "all",
          ...query,
        }),
      ),
    events: async () =>
      eventsOf(await host.harness.behavior.callRpc("changelog_list", {})),
  };
}

afterEach(async () => {
  vi.useRealTimers();
  for (const host of hosts.splice(0)) await host.harness.lifecycle.dispose();
});

describe("given a thread that went idle on a question picker with no reply", () => {
  it("then its question is a blocking Ask with the concrete options, recommended first, and the thread is pinged once", async () => {
    const bench = await load([
      { id: "thr-1", title: "Migrate the store", pickers: [DATABASE_QUESTION] },
    ]);

    const outcome = await bench.emitIdle("thr-1", null);

    expect(outcome.errors).toEqual([]);
    const items = await bench.openItems();
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      threadId: "thr-1",
      kind: "ask",
      text: "Database",
      blocking: true,
      status: "open",
    });
    expect(items[0]?.answers).toEqual([
      {
        label: "Shared Postgres (Recommended)",
        text: "Shared Postgres",
        route: "thread",
      },
      { label: "Local SQLite", text: "Local SQLite", route: "thread" },
    ]);
    expect(items[0]?.detail).toContain(
      "Which database should the migration target?",
    );

    expect(bench.harness.inspection.sdk.callsTo("threads.interactions.list")).toEqual([
      [{ threadId: "thr-1" }],
    ]);
    expect(bench.pushes).toEqual([{ to: "push-notifications" }]);
    expect(bench.harness.inspection.sdk.callsTo("threads.send")).toEqual([]);
    expect(bench.harness.inspection.sdk.callsTo("threads.fork")).toEqual([]);
    expect(bench.harness.inspection.sdk.callsTo("threads.spawn")).toEqual([]);
    expect(bench.harness.realtimeSignals).toContainEqual({
      channel: "thread-inbox",
      payload: { changed: "items" },
    });
  });

  it("then the very same picker seen by a later idle adds nothing and pings no one again", async () => {
    const bench = await load([
      { id: "thr-1", title: "Migrate the store", pickers: [DATABASE_QUESTION] },
    ]);

    await bench.emitIdle("thr-1", null);
    await bench.emitIdle("thr-1", null);
    await bench.emitPending("thr-1", DATABASE_QUESTION);
    await bench.emitIdle("thr-1", "Anything else?");

    expect(await bench.allItems()).toHaveLength(1);
    expect(bench.pushes).toHaveLength(1);
  });
});

describe("given a picker that appears while the plugin is running", () => {
  it("then the interaction event records it and one push announces it", async () => {
    const bench = await load([{ id: "thr-1", title: "Migrate the store" }]);

    await bench.emitPending("thr-1", DATABASE_QUESTION);

    const items = await bench.openItems();
    expect(items.map((item) => [item.kind, item.text, item.blocking])).toEqual([
      ["ask", "Database", true],
    ]);
    expect(bench.pushes).toEqual([{ to: "push-notifications" }]);
  });

  it("then a picker from another plugin, an approval or a hidden worker's card records nothing", async () => {
    const bench = await load([
      { id: "thr-1", title: "Migrate the store" },
      {
        id: "thr-worker",
        title: "Verifier",
        visibility: "hidden",
        pickers: [DATABASE_QUESTION],
      },
      {
        id: "thr-inbox-worker",
        title: "Extraction",
        originPluginId: "thread-inbox",
        pickers: [DATABASE_QUESTION],
      },
    ]);

    await bench.emitPending("thr-1", {
      ...DATABASE_QUESTION,
      pluginId: "secrets",
    });
    await bench.emitPending("thr-worker", DATABASE_QUESTION);
    await bench.emitPending("thr-inbox-worker", DATABASE_QUESTION);
    await bench.emitIdle("thr-worker", null);
    await bench.emitIdle("thr-inbox-worker", null);

    expect(await bench.allItems()).toEqual([]);
    expect(bench.pushes).toEqual([]);
    expect(
      bench.harness.inspection.sdk.callsTo("threads.interactions.list"),
    ).toEqual([]);
  });
});

describe("given a picker the user answered", () => {
  it("then the Ask closes itself with the answer once the thread resumes", async () => {
    const bench = await load([
      { id: "thr-1", title: "Migrate the store", pickers: [DATABASE_QUESTION] },
    ]);
    await bench.emitIdle("thr-1", null);

    bench.settle(DATABASE_QUESTION, {
      status: "resolved",
      answer: "Local SQLite",
    });
    await bench.emitIdle("thr-1", "Using SQLite then.");

    const closed = await bench.allItems();
    expect(closed[0]).toMatchObject({
      status: "closed",
      closure: {
        how: "answered",
        evidence: "answered in the thread: Local SQLite",
      },
    });
    expect((await bench.events()).filter((event) => event.kind === "item-closed")).toEqual([
      expect.objectContaining({
        kind: "item-closed",
        itemId: closed[0]?.id,
        reason: "answered in the thread: Local SQLite",
      }),
    ]);
    expect(bench.pushes).toHaveLength(1);
  });

  it("then a stale pending list never brings an answered picker back", async () => {
    const bench = await load([
      { id: "thr-1", title: "Migrate the store", pickers: [DATABASE_QUESTION] },
    ]);
    await bench.emitIdle("thr-1", null);
    bench.settle(DATABASE_QUESTION, {
      status: "resolved",
      answer: "Local SQLite",
    });
    await bench.emitIdle("thr-1", null);

    await bench.harness.behavior.runSchedule("picker-reconcile");

    const items = await bench.allItems();
    expect(items).toHaveLength(1);
    expect(items[0]?.status).toBe("closed");
  });
});

describe("given a thread that resumed after its picker was answered", () => {
  it("then the thread becoming active closes the Ask before the next reply", async () => {
    const bench = await load([
      { id: "thr-1", title: "Migrate the store", pickers: [DATABASE_QUESTION] },
    ]);
    await bench.emitIdle("thr-1", null);

    bench.settle(DATABASE_QUESTION, {
      status: "resolved",
      answer: "Shared Postgres",
    });
    await bench.emitActive("thr-1");

    expect((await bench.allItems())[0]).toMatchObject({
      status: "closed",
      closure: {
        how: "answered",
        evidence: "answered in the thread: Shared Postgres",
      },
    });
    expect(bench.pushes).toHaveLength(1);
  });
});

describe("given a picker the user dismissed", () => {
  it("then the periodic reconciliation closes it as moot with the reason, without a push", async () => {
    const bench = await load([
      { id: "thr-1", title: "Migrate the store", pickers: [DATABASE_QUESTION] },
    ]);
    await bench.emitIdle("thr-1", null);

    bench.settle(DATABASE_QUESTION, {
      status: "interrupted",
      statusReason: "user",
    });
    await bench.harness.behavior.runSchedule("picker-reconcile");

    const items = await bench.allItems();
    expect(items[0]).toMatchObject({
      status: "closed",
      closure: {
        how: "moot",
        evidence: "the question was dismissed without an answer",
      },
    });
    expect(bench.pushes).toHaveLength(1);
  });

  it("then a second run changes nothing", async () => {
    const bench = await load([
      { id: "thr-1", title: "Migrate the store", pickers: [DATABASE_QUESTION] },
    ]);
    await bench.emitIdle("thr-1", null);
    bench.settle(DATABASE_QUESTION, {
      status: "interrupted",
      statusReason: "timeout",
    });

    await bench.harness.behavior.runSchedule("picker-reconcile");
    await bench.harness.behavior.runSchedule("picker-reconcile");

    const events = await bench.events();
    expect(events.filter((event) => event.kind === "item-created")).toHaveLength(
      1,
    );
    expect(events.filter((event) => event.kind === "item-closed")).toHaveLength(
      1,
    );
  });
});

describe("given a restart that finds pickers already waiting", () => {
  it("then the startup reconciliation records them silently", async () => {
    const bench = await load([
      {
        id: "thr-1",
        title: "Migrate the store",
        pickers: [DATABASE_QUESTION],
      },
      {
        id: "thr-2",
        title: "Second thread",
        pickers: [
          {
            interactionId: "pint_2",
            questions: [
              {
                prompt: "Which environment should it run in?",
                shortLabel: "Environment",
                options: [
                  { value: "q0o0", label: "Staging (Recommended)" },
                  { value: "q0o1", label: "Production" },
                ],
              },
            ],
          },
        ],
      },
    ]);

    await bench.harness.behavior.runService("picker-reconcile").done;

    const items = await bench.openItems();
    expect(items.map((item) => [item.threadId, item.text]).sort()).toEqual([
      ["thr-1", "Database"],
      ["thr-2", "Environment"],
    ]);
    expect(bench.pushes).toEqual([]);
  });
});

describe("given an install over threads with pickers waiting", () => {
  it("then the backfill records the questions and stays silent", async () => {
    const bench = await load([
      {
        id: "thr-1",
        title: "Migrate the store",
        pickers: [DATABASE_QUESTION],
        reply: "Which database should the migration target?",
        modelReplies: [
          modelJson({
            items: [{ kind: "status", text: "Waiting on the database." }],
          }),
        ],
      },
    ]);

    await bench.harness.lifecycle.install();

    const items = await bench.openItems();
    expect(items.map((item) => [item.kind, item.text]).sort()).toEqual([
      ["ask", "Database"],
      ["status", "Waiting on the database."],
    ]);
    expect(bench.pushes).toEqual([]);
    expect(bench.harness.inspection.sdk.callsTo("threads.send")).toEqual([]);
  });
});

describe("given a shelved thread with a picker waiting", () => {
  it("then it is recorded but never pushes", async () => {
    const bench = await load([
      { id: "thr-1", title: "Migrate the store", pickers: [DATABASE_QUESTION] },
    ]);
    await bench.store.appendEvent({
      kind: "thread-shelved",
      threadId: "thr-1",
      reason: "not now",
    });

    await bench.emitPending("thr-1", DATABASE_QUESTION);
    await bench.emitIdle("thr-1", null);

    expect(await bench.openItems()).toHaveLength(1);
    expect(bench.pushes).toEqual([]);
  });
});

describe("given the Ask recorded from a picker", () => {
  it("then its own answer press sends the chosen option to the thread after the undo window", async () => {
    const bench = await load([
      { id: "thr-1", title: "Migrate the store", pickers: [DATABASE_QUESTION] },
    ]);
    await bench.emitIdle("thr-1", null);
    const [item] = await bench.openItems();
    if (item === undefined) throw new Error("expected an item");

    vi.useFakeTimers();
    await bench.harness.behavior.callRpc("answer_send", {
      itemId: item.id,
      text: "Local SQLite",
      route: "thread",
    });
    expect(bench.harness.inspection.sdk.callsTo("threads.send")).toEqual([]);

    await vi.advanceTimersByTimeAsync(3_000);

    expect(bench.harness.inspection.sdk.callsTo("threads.send")).toEqual([
      [
        {
          threadId: "thr-1",
          input: [
            { type: "text", text: "Local SQLite", mentions: [] },
          ],
          mode: "steer-if-active",
        },
      ],
    ]);
    expect(bench.harness.inspection.sdk.callsTo("threads.fork")).toEqual([]);
  });

  it("then Explain has something to show and the free text stays the user's own", async () => {
    const bench = await load([
      { id: "thr-1", title: "Migrate the store", pickers: [DATABASE_QUESTION] },
    ]);
    await bench.emitIdle("thr-1", null);

    const [item] = await bench.openItems();
    expect(item?.detail).toContain("Shared Postgres (Recommended)");
    expect(item?.premise).toBeUndefined();
    expect(item?.answers.every((answer) => answer.route === "thread")).toBe(true);
  });
});
