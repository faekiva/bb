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
import type { InboxThread } from "../src/read/inbox-threads.js";
import { modelJson, SIX_KINDS_REPLY } from "./fixtures.js";

const itemsOf = (result: unknown) => (result as { items: Item[] }).items;
const eventsOf = (result: unknown) =>
  (result as { events: ChangelogEvent[] }).events;
const threadsOf = (result: unknown) =>
  (result as { threads: InboxThread[] }).threads;
const readThreadIds = (
  harness: ReturnType<typeof createFakePluginHost>["harness"],
): (string | undefined)[] =>
  harness.inspection.sdk
    .callsTo("threads.get")
    .map(([args]) => (args as { threadId?: string }).threadId);

interface HostOptions {
  listed?: unknown[];
  replies?: Record<string, string | null>;
  modelReplies?: string[];
}

describe("given a plugin loaded into a fake bb host", () => {
  const hosts: ReturnType<typeof createFakePluginHost>[] = [];
  let workers = 0;

  const load = async (options: HostOptions = {}) => {
    const modelReplies = [...(options.modelReplies ?? [])];
    const host = createFakePluginHost({
      pluginId: "thread-inbox",
      sdk: {
        threads: {
          send: async () => ({
            ok: true,
            delivery: "sent",
            messageSequence: 1,
          }),
          fork: async () => makeThreadResponse({ id: "thr-child" }),
          spawn: async () => ({ id: `thr-worker-${++workers}` }),
          wait: async () => ({
            matched: true,
            target: { kind: "status" },
            thread: makeThreadResponse({ id: "thr-worker", status: "idle" }),
            threadId: "thr-worker",
          }),
          output: async ({ threadId }: { threadId: string }) => ({
            output: threadId.startsWith("thr-worker")
              ? (modelReplies.shift() ?? null)
              : (options.replies?.[threadId] ?? null),
          }),
          archive: async () => ({}),
          stop: async () => ({}),
          list: async () => options.listed ?? [],
        },
      },
    });
    hosts.push(host);
    await plugin(host.bb);
    return host;
  };

  afterEach(async () => {
    for (const host of hosts.splice(0)) await host.harness.lifecycle.dispose();
  });

  it("then the read surface answers from an empty store instead of failing", async () => {
    const { harness } = await load();

    expect(await harness.behavior.callRpc("items_list", {})).toEqual({
      items: [],
    });
    expect(await harness.behavior.callRpc("changelog_list", {})).toEqual({
      events: [],
    });
  });

  it("then an item written to the store comes back over RPC", async () => {
    const { bb, harness } = await load();
    const store = createPluginStorageStore({
      db: bb.storage.database() as unknown as PluginDatabase,
    });

    const item = await store.createItem({
      threadId: "thr-1",
      kind: "ask",
      text: "Which database should this use?",
      blocking: true,
      answers: [
        {
          label: "Postgres",
          text: "Use the shared Postgres.",
          route: "thread",
        },
      ],
    });
    await store.closeItem(item.id, {
      how: "moot",
      evidence: "settled itself",
    });

    const open = itemsOf(await harness.behavior.callRpc("items_list", {}));
    expect(open).toEqual([]);

    const all = itemsOf(
      await harness.behavior.callRpc("items_list", {
        status: "all",
        threadId: "thr-1",
      }),
    );
    expect(all.map((entry) => entry.id)).toEqual([item.id]);
    expect(all[0]?.answers).toEqual(item.answers);

    const events = eventsOf(
      await harness.behavior.callRpc("changelog_list", {}),
    ).filter((event) => event.kind !== "item-created");
    expect(events).toEqual([
      expect.objectContaining({
        kind: "item-closed",
        threadId: "thr-1",
        itemId: item.id,
        reason: "settled itself",
      }),
    ]);
  });

  it("then a query that is not an item query is refused at the wire", async () => {
    const { harness } = await load();
    await expect(
      harness.behavior.callRpc("items_list", { status: "shelved" }),
    ).rejects.toThrow();
  });

  it("then the read surface names every open thread and the thread above it", async () => {
    const { harness } = await load({
      listed: [
        {
          id: "thr-1",
          projectId: "proj-1",
          title: "Ship it",
          titleFallback: null,
          parentThreadId: null,
          originPluginId: null,
        },
        {
          id: "thr-2",
          projectId: "proj-1",
          title: null,
          titleFallback: "Untitled child",
          parentThreadId: "thr-1",
          originPluginId: null,
        },
        {
          id: "thr-worker",
          projectId: "proj-1",
          title: "Extraction worker",
          titleFallback: null,
          parentThreadId: null,
          originPluginId: "thread-inbox",
        },
      ],
    });

    expect(
      threadsOf(await harness.behavior.callRpc("threads_list", {})),
    ).toEqual([
      { id: "thr-1", title: "Ship it", parentThreadId: null, shelved: false },
      {
        id: "thr-2",
        title: "Untitled child",
        parentThreadId: "thr-1",
        shelved: false,
      },
    ]);
  });

  it("then a shelved thread is reported shelved until it is unshelved again", async () => {
    const { bb, harness } = await load({
      listed: [
        {
          id: "thr-1",
          projectId: "proj-1",
          title: "Ship it",
          titleFallback: null,
          parentThreadId: null,
          originPluginId: null,
        },
      ],
    });
    const store = createPluginStorageStore({
      db: bb.storage.database() as unknown as PluginDatabase,
    });

    await store.appendEvent({
      kind: "thread-shelved",
      threadId: "thr-1",
      reason: "parking it until the release",
    });

    expect(
      threadsOf(await harness.behavior.callRpc("threads_list", {}))[0]?.shelved,
    ).toBe(true);

    await store.appendEvent({
      kind: "thread-unshelved",
      threadId: "thr-1",
      reason: "back on the board",
    });

    expect(
      threadsOf(await harness.behavior.callRpc("threads_list", {}))[0]?.shelved,
    ).toBe(false);
  });

  it("then every thread's open items come back in one read", async () => {
    const { harness } = await load({
      modelReplies: [SIX_KINDS_REPLY, SIX_KINDS_REPLY],
    });

    await harness.behavior.emitThreadEvent("thread.idle", {
      thread: makeThreadResponse({ id: "thr-1", status: "idle" }),
      lastAssistantText: "reply from one",
    });
    await harness.behavior.emitThreadEvent("thread.idle", {
      thread: makeThreadResponse({ id: "thr-2", status: "idle" }),
      lastAssistantText: "reply from two",
    });

    const items = itemsOf(await harness.behavior.callRpc("items_list", {}));
    expect(items).toHaveLength(12);
    expect(new Set(items.map((entry) => entry.threadId))).toEqual(
      new Set(["thr-1", "thr-2"]),
    );
    expect(harness.realtimeSignals).toContainEqual({
      channel: "thread-inbox",
      payload: { changed: "items" },
    });
  });

  it("then a thread going idle puts its reply's six kinds in the inbox", async () => {
    const { harness } = await load({ modelReplies: [SIX_KINDS_REPLY] });

    await harness.behavior.emitThreadEvent("thread.idle", {
      thread: makeThreadResponse({ id: "thr-1", status: "idle" }),
      lastAssistantText: "Where should the migration point?",
    });

    const items = itemsOf(await harness.behavior.callRpc("items_list", {}));
    expect(items.map((item) => item.kind).sort()).toEqual(
      ["ask", "find", "offer", "pr", "status", "your-task"].sort(),
    );
    expect(items.every((item) => item.threadId === "thr-1")).toBe(true);
    expect(
      itemsOf(await harness.behavior.callRpc("items_list", {})),
    ).toHaveLength(6);
    expect(
      eventsOf(await harness.behavior.callRpc("changelog_list", {})).map(
        (event) => event.kind,
      ),
    ).toEqual([
      "item-created",
      "item-created",
      "item-created",
      "item-created",
      "item-created",
      "item-created",
    ]);
  });

  it("then a thread open in a connected window extracts on the focused model and every other thread on the flex model", async () => {
    const { harness } = await load({
      modelReplies: [
        modelJson({ items: [{ kind: "status", text: "focused" }] }),
        modelJson({ items: [{ kind: "status", text: "unfocused" }] }),
        modelJson({ items: [{ kind: "status", text: "saved setting" }] }),
      ],
    });

    await harness.behavior.callRpc("focus_report", {
      windowId: "win-1",
      threadId: "thr-focused",
    });
    await harness.behavior.emitThreadEvent("thread.idle", {
      thread: makeThreadResponse({ id: "thr-focused", status: "idle" }),
      lastAssistantText: "reply",
    });
    await harness.behavior.emitThreadEvent("thread.idle", {
      thread: makeThreadResponse({ id: "thr-other", status: "idle" }),
      lastAssistantText: "reply",
    });
    await harness.behavior.setSettings({ focusedModel: "other/fast" });
    await harness.behavior.emitThreadEvent("thread.idle", {
      thread: makeThreadResponse({ id: "thr-focused", status: "idle" }),
      lastAssistantText: "reply",
    });

    const models = harness.inspection.sdk
      .callsTo("threads.spawn")
      .map((args) => (args[0] as { model: string }).model);
    expect(models).toEqual([
      "neuralwatt/nw-flash",
      "neuralwatt/nw-flash-flex",
      "other/fast",
    ]);
  });

  it("then archiving a thread closes its items and unarchiving reopens them", async () => {
    const { harness } = await load({ modelReplies: [SIX_KINDS_REPLY] });
    await harness.behavior.emitThreadEvent("thread.idle", {
      thread: makeThreadResponse({ id: "thr-1", status: "idle" }),
      lastAssistantText: "reply",
    });

    await harness.behavior.emitThreadEvent("thread.archived", {
      thread: makeThreadResponse({ id: "thr-1", archivedAt: 1 }),
    });

    expect(itemsOf(await harness.behavior.callRpc("items_list", {}))).toEqual(
      [],
    );
    const closed = eventsOf(
      await harness.behavior.callRpc("changelog_list", {}),
    );
    expect(closed.map((event) => event.reason)).toContain("thread archived");
    expect(closed).toContainEqual(
      expect.objectContaining({ kind: "thread-archived", threadId: "thr-1" }),
    );

    await harness.behavior.emitThreadEvent("thread.unarchived", {
      thread: makeThreadResponse({ id: "thr-1" }),
    });

    expect(
      itemsOf(await harness.behavior.callRpc("items_list", {})),
    ).toHaveLength(6);
    expect(
      eventsOf(await harness.behavior.callRpc("changelog_list", {})),
    ).toContainEqual(
      expect.objectContaining({
        kind: "thread-unarchived",
        threadId: "thr-1",
      }),
    );
  });

  it("then installing extracts the latest reply of every open thread", async () => {
    const { harness } = await load({
      listed: [
        {
          id: "thr-1",
          projectId: "proj-1",
          title: "Ship it",
          originPluginId: null,
        },
        {
          id: "thr-2",
          projectId: "proj-1",
          title: "Fix it",
          originPluginId: null,
        },
      ],
      replies: {
        "thr-1": "reply one",
        "thr-2": "reply two",
      },
      modelReplies: [
        modelJson({ items: [{ kind: "status", text: "Where thr-1 stands." }] }),
        modelJson({ items: [{ kind: "status", text: "Where thr-2 stands." }] }),
      ],
    });

    await harness.lifecycle.install();

    const items = itemsOf(
      await harness.behavior.callRpc("items_list", { status: "all" }),
    );
    expect(items.map((item) => [item.threadId, item.text]).sort()).toEqual([
      ["thr-1", "Where thr-1 stands."],
      ["thr-2", "Where thr-2 stands."],
    ]);
  });

  it("then a bundled plugin's first load backfills once and remembers that it did", async () => {
    const { harness } = await load({
      listed: [
        {
          id: "thr-1",
          projectId: "proj-1",
          title: "Ship it",
          originPluginId: null,
        },
      ],
      replies: { "thr-1": "reply one" },
      modelReplies: [
        modelJson({ items: [{ kind: "status", text: "Where thr-1 stands." }] }),
      ],
    });

    await harness.behavior.runService("backfill").done;
    const spawns = harness.inspection.sdk.callsTo("threads.spawn").length;
    await harness.behavior.runService("backfill").done;

    expect(spawns).toBe(1);
    expect(harness.inspection.sdk.callsTo("threads.spawn")).toHaveLength(1);
    expect(
      itemsOf(await harness.behavior.callRpc("items_list", {})),
    ).toHaveLength(1);
  });
});

describe("given an open Ask with recommended answers", () => {
  const hosts: ReturnType<typeof createFakePluginHost>[] = [];

  const load = async () => {
    const host = createFakePluginHost({
      pluginId: "thread-inbox",
      sdk: {
        threads: {
          send: async () => ({
            ok: true,
            delivery: "sent",
            messageSequence: 1,
          }),
          fork: async () => makeThreadResponse({ id: "thr-child" }),
          list: async () => [],
        },
      },
    });
    hosts.push(host);
    await plugin(host.bb);
    const store = createPluginStorageStore({
      db: host.bb.storage.database() as unknown as PluginDatabase,
    });
    const item = await store.createItem({
      threadId: "thr-1",
      kind: "ask",
      text: "Which database should the migration use?",
      answers: [
        {
          label: "Postgres",
          text: "Use the shared Postgres.",
          route: "thread",
        },
        { label: "SQLite", text: "Keep it local.", route: "child" },
      ],
    });
    return { host, store, item };
  };

  afterEach(async () => {
    vi.useRealTimers();
    for (const host of hosts.splice(0)) await host.harness.lifecycle.dispose();
  });

  it("then pressing an answer sends nothing until the three-second window closes, then steers the thread once", async () => {
    const { host, item } = await load();
    vi.useFakeTimers();

    const result = await host.harness.behavior.callRpc("answer_send", {
      itemId: item.id,
      text: "Use the shared Postgres.",
      route: "thread",
    });

    expect(result).toEqual({
      pending: {
        itemId: item.id,
        threadId: "thr-1",
        text: "Use the shared Postgres.",
        route: "thread",
        pressedAt: expect.any(String),
        undoUntil: expect.any(String),
      },
    });
    expect(host.harness.inspection.sdk.callsTo("threads.send")).toEqual([]);
    expect(host.harness.inspection.sdk.callsTo("threads.fork")).toEqual([]);

    await vi.advanceTimersByTimeAsync(2_999);
    expect(host.harness.inspection.sdk.callsTo("threads.send")).toEqual([]);

    await vi.advanceTimersByTimeAsync(1);
    expect(host.harness.inspection.sdk.callsTo("threads.send")).toEqual([
      [
        {
          threadId: "thr-1",
          input: [
            { type: "text", text: "Use the shared Postgres.", mentions: [] },
          ],
          mode: "steer-if-active",
        },
      ],
    ]);
    expect(host.harness.inspection.sdk.callsTo("threads.fork")).toEqual([]);
    expect(
      eventsOf(await host.harness.behavior.callRpc("changelog_list", {})).filter(
        (event) => event.kind === "answer-sent",
      ),
    ).toEqual([
      expect.objectContaining({
        kind: "answer-sent",
        threadId: "thr-1",
        itemId: item.id,
      }),
    ]);
    expect(host.harness.realtimeSignals).toContainEqual({
      channel: "thread-inbox",
      payload: { changed: "answers" },
    });
  });

  it("then Undo inside the window means no message and no child", async () => {
    const { host, item } = await load();
    vi.useFakeTimers();

    await host.harness.behavior.callRpc("answer_send", {
      itemId: item.id,
      text: "Use the shared Postgres.",
      route: "thread",
    });
    expect(await host.harness.behavior.callRpc("answers_pending", {})).toEqual({
      answers: [
        expect.objectContaining({ itemId: item.id, threadId: "thr-1" }),
      ],
    });

    expect(
      await host.harness.behavior.callRpc("answer_undo", { itemId: item.id }),
    ).toEqual({ undone: true });

    await vi.advanceTimersByTimeAsync(10_000);

    expect(host.harness.inspection.sdk.callsTo("threads.send")).toEqual([]);
    expect(host.harness.inspection.sdk.callsTo("threads.fork")).toEqual([]);
    expect(
      eventsOf(
        await host.harness.behavior.callRpc("changelog_list", {}),
      ).filter((event) => event.kind !== "item-created"),
    ).toEqual([]);
    expect(await host.harness.behavior.callRpc("answers_pending", {})).toEqual({
      answers: [],
    });
  });

  it("then a child-route answer forks a child from the thread and says so in the changelog", async () => {
    const { host, item } = await load();
    vi.useFakeTimers();

    await host.harness.behavior.callRpc("answer_send", {
      itemId: item.id,
      text: "Keep it local.",
      route: "child",
    });
    await vi.advanceTimersByTimeAsync(3_000);

    expect(host.harness.inspection.sdk.callsTo("threads.send")).toEqual([]);
    expect(host.harness.inspection.sdk.callsTo("threads.fork")).toEqual([
      [
        {
          sourceThreadId: "thr-1",
          input: [{ type: "text", text: "Keep it local.", mentions: [] }],
          origin: "plugin",
          originPluginId: "thread-inbox",
        },
      ],
    ]);
    expect(
      eventsOf(await host.harness.behavior.callRpc("changelog_list", {})).filter(
        (event) => event.kind === "child-started",
      ),
    ).toEqual([
      expect.objectContaining({
        kind: "child-started",
        threadId: "thr-1",
        itemId: item.id,
        reason: 'Started child thread thr-child: "Keep it local."',
      }),
    ]);
  });

  it("then an item that is no longer open refuses the press instead of scheduling anything", async () => {
    const { host, store, item } = await load();
    await store.closeItem(item.id, { how: "answered", evidence: "settled" });
    vi.useFakeTimers();

    await expect(
      host.harness.behavior.callRpc("answer_send", {
        itemId: item.id,
        text: "Use the shared Postgres.",
        route: "thread",
      }),
    ).rejects.toThrow(/already closed/);

    await vi.advanceTimersByTimeAsync(10_000);
    expect(host.harness.inspection.sdk.callsTo("threads.send")).toEqual([]);
  });

  it("then the undo window is three seconds wide as reported on the wire", async () => {
    const { host, item } = await load();

    const result = (await host.harness.behavior.callRpc("answer_send", {
      itemId: item.id,
      text: "Use the shared Postgres.",
      route: "thread",
    })) as { pending: { pressedAt: string; undoUntil: string } };

    expect(
      Date.parse(result.pending.undoUntil) -
        Date.parse(result.pending.pressedAt),
    ).toBe(3_000);
    await host.harness.behavior.callRpc("answer_undo", { itemId: item.id });
  });
});

const CLAIM_REPLY = modelJson({
  items: [
    {
      kind: "find",
      text: "The staging health URL returns 503.",
      premise: "the staging health URL is broken",
    },
    { kind: "status", text: "The migration is blocked on the database choice." },
  ],
});

const NO_CLAIM_REPLY = modelJson({
  items: [
    { kind: "ask", text: "Which database should the migration use?" },
    { kind: "offer", text: "I can also tidy the deployment docs." },
    { kind: "status", text: "Waiting on the database choice." },
  ],
});

const verdictJson = (verdict: string, evidence: string): string =>
  JSON.stringify({ verdict, evidence });

interface ClaimHostOptions {
  modelReplies?: string[];
  verifierReplies?: (string | null)[];
  listed?: unknown[];
  replies?: Record<string, string | null>;
}

describe("given a reply that reports a problem with the world", () => {
  const hosts: ReturnType<typeof createFakePluginHost>[] = [];

  const load = async (options: ClaimHostOptions = {}) => {
    const modelReplies = [...(options.modelReplies ?? [])];
    const verifierReplies = [...(options.verifierReplies ?? [])];
    const observed: { verificationDuringCheck?: string } = {};
    let workers = 0;
    let verifiers = 0;
    let storeRef: InboxStore | undefined;

    const host = createFakePluginHost({
      pluginId: "thread-inbox",
      sdk: {
        threads: {
          get: async ({ threadId }: { threadId: string }) =>
            makeThreadResponse({ id: threadId, projectId: "proj-1" }),
          spawn: async (args: { pluginMetadata?: { purpose?: string } }) => ({
            id:
              args.pluginMetadata?.purpose === "thread-inbox-verification"
                ? `thr-verify-${++verifiers}`
                : `thr-worker-${++workers}`,
          }),
          wait: async ({ threadId }: { threadId: string }) => ({
            matched: true,
            target: { kind: "status" },
            thread: makeThreadResponse({ id: threadId, status: "idle" }),
            threadId,
          }),
          output: async ({ threadId }: { threadId: string }) => {
            if (!threadId.startsWith("thr-verify")) {
              return {
                output: threadId.startsWith("thr-worker")
                  ? (modelReplies.shift() ?? null)
                  : (options.replies?.[threadId] ?? null),
              };
            }
            const open = await storeRef?.listItems({ status: "all" });
            observed.verificationDuringCheck = open?.find(
              (item) => item.premise !== undefined,
            )?.verification;
            return { output: verifierReplies.shift() ?? null };
          },
          archive: async () => ({}),
          stop: async () => ({}),
          list: async () => options.listed ?? [],
        },
      },
    });
    hosts.push(host);
    await plugin(host.bb);
    const store = createPluginStorageStore({
      db: host.bb.storage.database() as unknown as PluginDatabase,
    });
    storeRef = store;
    return { ...host, store, observed };
  };

  afterEach(async () => {
    for (const host of hosts.splice(0)) await host.harness.lifecycle.dispose();
  });

  const idle = async (
    harness: ReturnType<typeof createFakePluginHost>["harness"],
    threadId: string,
    text: string,
  ) => {
    await harness.behavior.emitThreadEvent("thread.idle", {
      thread: makeThreadResponse({
        id: threadId,
        projectId: "proj-1",
        status: "idle",
      }),
      lastAssistantText: text,
    });
  };

  const verifierSpawns = (
    harness: ReturnType<typeof createFakePluginHost>["harness"],
  ) =>
    harness.inspection.sdk
      .callsTo("threads.spawn")
      .map(([args]) => args as Record<string, unknown>)
      .filter(
        (args) =>
          (args["pluginMetadata"] as { purpose?: string } | undefined)
            ?.purpose === "thread-inbox-verification",
      );

  it("then a real verifier thread checks it, the item spins while it runs, and it settles with its check and evidence", async () => {
    const host = await load({
      modelReplies: [CLAIM_REPLY],
      verifierReplies: [
        verdictJson(
          "verified",
          "Loaded https://example.test/health: 503 as reported.",
        ),
      ],
    });

    await idle(host.harness, "thr-1", "The staging health URL returns 503.");

    const checked = await vi.waitFor(async () => {
      const items = itemsOf(
        await host.harness.behavior.callRpc("items_list", {}),
      );
      const find = items.find((item) => item.kind === "find");
      expect(find?.verification).toBe("verified");
      return find as Item;
    });

    expect(host.observed.verificationDuringCheck).toBe("verifying");
    expect(checked.status).toBe("open");
    expect(checked.verificationEvidence).toBe(
      "Loaded https://example.test/health: 503 as reported.",
    );

    const [spawn] = verifierSpawns(host.harness);
    expect(spawn).toMatchObject({
      projectId: "proj-1",
      visibility: "hidden",
      model: "neuralwatt/nw-flash-flex",
      environment: { type: "project-default" },
      origin: "plugin",
      originPluginId: "thread-inbox",
      pluginMetadata: {
        purpose: "thread-inbox-verification",
        itemId: checked.id,
        itemThreadId: "thr-1",
      },
    });
    expect(spawn?.["title"]).toMatch(/^thread-inbox premise check: /u);
    const prompt = spawn?.["prompt"] as string;
    expect(prompt).toContain("<claim>the staging health URL is broken</claim>");
    expect(prompt).toContain("Read only");
    expect(spawn?.["parentThreadId"]).toBeUndefined();

    const archived = host.harness.inspection.sdk
      .callsTo("threads.archive")
      .map(([args]) => (args as { threadId: string }).threadId);
    expect(archived).toContain("thr-verify-1");
    expect(
      host.harness.inspection.sdk
        .callsTo("threads.stop")
        .map(([args]) => (args as { threadId: string }).threadId),
    ).toContain("thr-verify-1");

    expect(eventsOf(await host.harness.behavior.callRpc("changelog_list", {}))
      .map((event) => event.kind))
      .not.toContain("item-closed");
    expect(
      host.harness.realtimeSignals.filter(
        (signal) => signal.channel === "thread-inbox",
      ).length,
    ).toBeGreaterThanOrEqual(3);
  });

  it("then a claim that does not hold is dismissed with the check and its reason in the changelog", async () => {
    const host = await load({
      modelReplies: [CLAIM_REPLY],
      verifierReplies: [
        verdictJson("refuted", "The URL answered 200 OK from this host."),
      ],
    });

    await idle(host.harness, "thr-1", "The staging health URL returns 503.");

    const closed = await vi.waitFor(async () => {
      const all = itemsOf(
        await host.harness.behavior.callRpc("items_list", { status: "all" }),
      );
      const find = all.find((item) => item.kind === "find");
      expect(find?.status).toBe("closed");
      return find as Item;
    });

    expect(closed.closure).toMatchObject({ how: "premise-refuted" });
    expect(closed.closure?.evidence).toContain("answered 200 OK");
    expect(
      itemsOf(await host.harness.behavior.callRpc("items_list", {})).map(
        (item) => item.kind,
      ),
    ).not.toContain("find");

    const events = eventsOf(
      await host.harness.behavior.callRpc("changelog_list", {}),
    );
    const dismissal = events.find(
      (event) => event.kind === "item-closed" && event.itemId === closed.id,
    );
    expect(dismissal?.reason).toContain("the claim does not hold");
    expect(dismissal?.reason).toContain("answered 200 OK");
  });

  it("then a reply that rests on nothing about the world spawns no verifier", async () => {
    const host = await load({ modelReplies: [NO_CLAIM_REPLY] });

    await idle(host.harness, "thr-1", "Which database should this use?");
    await vi.waitFor(async () => {
      expect(
        itemsOf(await host.harness.behavior.callRpc("items_list", {})).length,
      ).toBe(3);
    });

    expect(verifierSpawns(host.harness)).toEqual([]);
    expect(readThreadIds(host.harness).filter((id) => id !== "thr-1")).toEqual(
      [],
    );
    expect(
      itemsOf(await host.harness.behavior.callRpc("items_list", {})).every(
        (item) => item.verification === "unverified",
      ),
    ).toBe(true);
  });

  it("then repeated idle extraction and the backfill never spawn a second verifier for the same claim", async () => {
    const host = await load({
      modelReplies: [CLAIM_REPLY, CLAIM_REPLY],
      verifierReplies: [verdictJson("verified", "503 confirmed.")],
    });

    await idle(host.harness, "thr-1", "The staging health URL returns 503.");
    await vi.waitFor(async () => {
      expect(verifierSpawns(host.harness)).toHaveLength(1);
    });
    await vi.waitFor(async () => {
      const find = itemsOf(
        await host.harness.behavior.callRpc("items_list", {}),
      ).find((item) => item.kind === "find");
      expect(find?.verification).toBe("verified");
    });

    await idle(host.harness, "thr-1", "The staging health URL returns 503.");
    await host.harness.behavior.runService("backfill").done;
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(verifierSpawns(host.harness)).toHaveLength(1);
    expect(host.harness.inspection.sdk.callsTo("threads.spawn")).toHaveLength(3);
  });

  it("then the verifier thread's own idle is neither extracted nor checked again", async () => {
    const host = await load({
      modelReplies: [CLAIM_REPLY],
      verifierReplies: [verdictJson("verified", "503 confirmed.")],
    });
    await idle(host.harness, "thr-1", "The staging health URL returns 503.");
    await vi.waitFor(async () => {
      expect(verifierSpawns(host.harness)).toHaveLength(1);
    });
    const spawnsBefore =
      host.harness.inspection.sdk.callsTo("threads.spawn").length;

    await host.harness.behavior.emitThreadEvent("thread.idle", {
      thread: makeThreadResponse({
        id: "thr-verify-1",
        projectId: "proj-1",
        status: "idle",
        visibility: "hidden",
        originPluginId: "thread-inbox",
      }),
      lastAssistantText: "I checked the URL: 503.",
    });
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(host.harness.inspection.sdk.callsTo("threads.spawn")).toHaveLength(
      spawnsBefore,
    );
    expect(verifierSpawns(host.harness)).toHaveLength(1);
  });

  it("then a malformed verifier answer leaves the item unverified rather than verified", async () => {
    const host = await load({
      modelReplies: [CLAIM_REPLY],
      verifierReplies: ["I could not reach the host."],
    });

    await idle(host.harness, "thr-1", "The staging health URL returns 503.");

    await vi.waitFor(() => {
      expect(
        host.harness.logEntries.some((entry) =>
          entry.message.includes("no usable verdict"),
        ),
      ).toBe(true);
    });
    const find = itemsOf(
      await host.harness.behavior.callRpc("items_list", {}),
    ).find((item) => item.kind === "find");
    expect(find?.verification).toBe("unverified");
    expect(find?.verificationEvidence).toBeUndefined();
    expect(find?.status).toBe("open");
  });

  it("then a restart's recovery service leaves a check that may still be running alone", async () => {
    const host = await load({ verifierReplies: [] });
    const item = await host.store.createItem({
      threadId: "thr-1",
      kind: "find",
      text: "The staging health URL returns 503.",
      premise: "the staging health URL is broken",
    });
    await host.store.updateItem(item.id, { verification: "verifying" });

    expect(
      host.harness.registrations.services.map((service) => service.name),
    ).toContain("verification-recovery");
    expect(
      host.harness.registrations.schedules.find(
        (schedule) => schedule.name === "verification-recovery",
      )?.cron,
    ).toBe("*/10 * * * *");

    await host.harness.behavior.runService("verification-recovery").done;
    await host.harness.behavior.runSchedule("verification-recovery");

    const kept = await host.store.getItem(item.id);
    expect(kept).toMatchObject({
      status: "open",
      verification: "verifying",
    });
    expect(kept?.verificationEvidence).toBeUndefined();
    expect(verifierSpawns(host.harness)).toEqual([]);
  });

  it("then a restart finishes a claim a previous process left verifying", async () => {
    const host = await load({
      verifierReplies: [verdictJson("verified", "503 confirmed after restart.")],
    });
    const item = await host.store.createItem({
      threadId: "thr-1",
      kind: "find",
      text: "The staging health URL returns 503.",
      premise: "the staging health URL is broken",
    });
    await host.store.updateItem(item.id, { verification: "verifying" });

    await host.harness.behavior.runService("verification").done;

    const settled = await host.store.getItem(item.id);
    expect(settled).toMatchObject({
      status: "open",
      verification: "verified",
      verificationEvidence: "503 confirmed after restart.",
    });
    expect(verifierSpawns(host.harness)).toHaveLength(1);
  });
});

const BLOCKING_ASK_REPLY = modelJson({
  items: [
    {
      kind: "ask",
      text: "Which database should the migration use?",
      blocking: true,
    },
    { kind: "status", text: "Waiting on the database choice." },
  ],
});

const CLAIM_BLOCKING_ASK_REPLY = modelJson({
  items: [
    {
      kind: "ask",
      text: "I can't continue the migration until the staging health URL is back.",
      blocking: true,
      premise: "the staging health URL is broken",
    },
    { kind: "status", text: "Blocked on the staging health URL." },
  ],
});

const CLAIM_BLOCKING_ASK_TEXT =
  "I can't continue the migration until the staging health URL is back.";

interface PushInput {
  title?: string;
  body?: string;
  threadId?: string;
}

describe("given a blocking item that a reply rests on the world for", () => {
  const hosts: ReturnType<typeof createFakePluginHost>[] = [];

  const load = async (options: ClaimHostOptions = {}) => {
    const modelReplies = [...(options.modelReplies ?? [])];
    const verifierReplies = [...(options.verifierReplies ?? [])];
    const pushes: PushInput[] = [];
    let verifiers = 0;
    let release: (() => void) | undefined;
    let gate: Promise<void> | undefined;

    const host = createFakePluginHost({
      pluginId: "thread-inbox",
      sdk: {
        plugins: {
          callRpc: async (args: unknown) => {
            pushes.push((args as { input?: PushInput }).input ?? {});
            return { ok: true, channels: ["mobile"] };
          },
        },
        threads: {
          get: async ({ threadId }: { threadId: string }) =>
            makeThreadResponse({
              id: threadId,
              projectId: "proj-1",
              title: threadId === "thr-1" ? "Migrate the store" : null,
            }),
          spawn: async (args: { pluginMetadata?: { purpose?: string } }) => ({
            id:
              args.pluginMetadata?.purpose === "thread-inbox-verification"
                ? `thr-verify-${++verifiers}`
                : "thr-worker-1",
          }),
          wait: async ({ threadId }: { threadId: string }) => ({
            matched: true,
            target: { kind: "status" },
            thread: makeThreadResponse({ id: threadId, status: "idle" }),
            threadId,
          }),
          output: async ({ threadId }: { threadId: string }) => {
            if (threadId.startsWith("thr-verify")) {
              if (gate !== undefined) await gate;
              return { output: verifierReplies.shift() ?? null };
            }
            if (threadId.startsWith("thr-worker")) {
              return { output: modelReplies.shift() ?? null };
            }
            return { output: options.replies?.[threadId] ?? null };
          },
          archive: async () => ({}),
          stop: async () => ({}),
          list: async () => options.listed ?? [],
        },
      },
    });
    hosts.push(host);
    await plugin(host.bb);
    const store = createPluginStorageStore({
      db: host.bb.storage.database() as unknown as PluginDatabase,
    });
    return {
      ...host,
      store,
      pushes,
      holdVerifier() {
        gate = new Promise<void>((resolve) => {
          release = resolve;
        });
      },
      releaseVerifier() {
        release?.();
      },
    };
  };

  afterEach(async () => {
    for (const host of hosts.splice(0)) await host.harness.lifecycle.dispose();
  });

  const idle = async (
    harness: ReturnType<typeof createFakePluginHost>["harness"],
    text: string,
  ) => {
    await harness.behavior.emitThreadEvent("thread.idle", {
      thread: makeThreadResponse({
        id: "thr-1",
        projectId: "proj-1",
        title: "Migrate the store",
        status: "idle",
      }),
      lastAssistantText: text,
    });
  };

  const verifierChecks = (
    harness: ReturnType<typeof createFakePluginHost>["harness"],
  ) =>
    harness.inspection.sdk
      .callsTo("threads.spawn")
      .map(([args]) => args as Record<string, unknown>)
      .filter(
        (args) =>
          (args["pluginMetadata"] as { purpose?: string } | undefined)
            ?.purpose === "thread-inbox-verification",
      );

  it("then a blocker with no claim behind it is pushed as the thread goes idle", async () => {
    const host = await load({ modelReplies: [BLOCKING_ASK_REPLY] });

    await idle(host.harness, "Which database should the migration use?");

    await vi.waitFor(() => {
      expect(host.pushes).toHaveLength(1);
    });
    expect(host.pushes[0]).toEqual({
      title: "Blocked: Migrate the store",
      body: "Which database should the migration use?",
      threadId: "thr-1",
    });
    expect(verifierChecks(host.harness)).toEqual([]);
    expect(readThreadIds(host.harness).filter((id) => id !== "thr-1")).toEqual(
      [],
    );
  });

  it("then nothing is pushed while its claim is unchecked, one push lands when the claim verifies, and a second idle adds none", async () => {
    const host = await load({
      modelReplies: [CLAIM_BLOCKING_ASK_REPLY, CLAIM_BLOCKING_ASK_REPLY],
      verifierReplies: [
        verdictJson("verified", "Loaded https://example.test/health: 503."),
      ],
    });
    host.holdVerifier();

    await idle(host.harness, CLAIM_BLOCKING_ASK_TEXT);

    const checking = await vi.waitFor(async () => {
      const open = itemsOf(
        await host.harness.behavior.callRpc("items_list", {}),
      );
      const ask = open.find((item) => item.kind === "ask");
      expect(ask?.notifyPending).toBe(true);
      return ask as Item;
    });
    expect(checking.verification).toBe("verifying");
    expect(verifierChecks(host.harness)).toHaveLength(1);
    expect(host.pushes).toEqual([]);

    host.releaseVerifier();

    await vi.waitFor(async () => {
      expect(host.pushes).toHaveLength(1);
    });
    expect(host.pushes[0]).toEqual({
      title: "Blocked: Migrate the store",
      body: CLAIM_BLOCKING_ASK_TEXT,
      threadId: "thr-1",
    });
    expect(await host.store.getItem(checking.id)).toMatchObject({
      verification: "verified",
      notifyPending: false,
    });

    await idle(host.harness, CLAIM_BLOCKING_ASK_TEXT);
    await host.harness.behavior.runService("verification").done;
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(host.pushes).toHaveLength(1);
    expect(verifierChecks(host.harness)).toHaveLength(1);
  });

  it("then a claim the verifier refutes pushes nothing and dismisses its item", async () => {
    const host = await load({
      modelReplies: [CLAIM_BLOCKING_ASK_REPLY],
      verifierReplies: [
        verdictJson("refuted", "The URL answered 200 OK from this host."),
      ],
    });

    await idle(host.harness, CLAIM_BLOCKING_ASK_TEXT);

    const dismissed = await vi.waitFor(async () => {
      const all = itemsOf(
        await host.harness.behavior.callRpc("items_list", { status: "all" }),
      );
      const ask = all.find((item) => item.kind === "ask");
      expect(ask?.status).toBe("closed");
      return ask as Item;
    });

    expect(dismissed.closure).toMatchObject({ how: "premise-refuted" });
    expect(host.pushes).toEqual([]);
  });

  it("then an install backfill checks its claims and pushes none of them", async () => {
    const host = await load({
      modelReplies: [CLAIM_BLOCKING_ASK_REPLY, CLAIM_BLOCKING_ASK_REPLY],
      listed: [
        makeThreadResponse({
          id: "thr-1",
          projectId: "proj-1",
          title: "Migrate the store",
        }),
      ],
      replies: { "thr-1": CLAIM_BLOCKING_ASK_TEXT },
      verifierReplies: [
        verdictJson("verified", "503 confirmed."),
      ],
    });

    await host.harness.behavior.runService("backfill").done;

    const checked = await vi.waitFor(async () => {
      const open = itemsOf(
        await host.harness.behavior.callRpc("items_list", {}),
      );
      const ask = open.find((item) => item.kind === "ask");
      expect(ask?.verification).toBe("verified");
      return ask as Item;
    });

    expect(checked.notifyPending).toBe(false);
    expect(host.pushes).toEqual([]);
  });
});
