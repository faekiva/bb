import {
  createFakePluginHost,
  makeThreadResponse,
} from "@get-bb/plugin-sdk/testing";
import { afterEach, describe, expect, it } from "vitest";
import plugin from "../server.js";
import {
  createPluginStorageStore,
  type PluginDatabase,
} from "../src/store/plugin-storage.js";
import type { ChangelogEvent, Item } from "../src/store/types.js";
import { modelJson, SIX_KINDS_REPLY } from "./fixtures.js";

const itemsOf = (result: unknown) => (result as { items: Item[] }).items;
const eventsOf = (result: unknown) =>
  (result as { events: ChangelogEvent[] }).events;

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
    expect(itemsOf(await harness.behavior.callRpc("items_list", {}))).toHaveLength(6);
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
        { id: "thr-1", projectId: "proj-1", title: "Ship it", originPluginId: null },
        { id: "thr-2", projectId: "proj-1", title: "Fix it", originPluginId: null },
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
    expect(
      items.map((item) => [item.threadId, item.text]).sort(),
    ).toEqual([
      ["thr-1", "Where thr-1 stands."],
      ["thr-2", "Where thr-2 stands."],
    ]);
  });

  it("then a bundled plugin's first load backfills once and remembers that it did", async () => {
    const { harness } = await load({
      listed: [
        { id: "thr-1", projectId: "proj-1", title: "Ship it", originPluginId: null },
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
