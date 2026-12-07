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
import type { ChangelogEvent, Item } from "../src/store/types.js";
import type { InboxThread } from "../src/read/inbox-threads.js";
import { modelJson, SIX_KINDS_REPLY } from "./fixtures.js";

const itemsOf = (result: unknown) => (result as { items: Item[] }).items;
const eventsOf = (result: unknown) =>
  (result as { events: ChangelogEvent[] }).events;
const threadsOf = (result: unknown) =>
  (result as { threads: InboxThread[] }).threads;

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
    );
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
      eventsOf(await harness.behavior.callRpc("changelog_list", {})),
    ).toEqual([]);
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
      eventsOf(await host.harness.behavior.callRpc("changelog_list", {})),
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
      eventsOf(await host.harness.behavior.callRpc("changelog_list", {})),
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
      eventsOf(await host.harness.behavior.callRpc("changelog_list", {})),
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
