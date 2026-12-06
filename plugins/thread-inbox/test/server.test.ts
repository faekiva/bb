import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { afterEach, describe, expect, it } from "vitest";
import plugin from "../server.js";
import {
  createPluginStorageStore,
  type PluginDatabase,
} from "../src/store/plugin-storage.js";
import type { ChangelogEvent, Item } from "../src/store/types.js";

const itemsOf = (result: unknown) => (result as { items: Item[] }).items;
const eventsOf = (result: unknown) =>
  (result as { events: ChangelogEvent[] }).events;

describe("given a plugin loaded into a fake bb host", () => {
  const hosts: ReturnType<typeof createFakePluginHost>[] = [];

  const load = async () => {
    const host = createFakePluginHost({ pluginId: "thread-inbox" });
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
});
