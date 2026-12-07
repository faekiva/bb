import Database from "better-sqlite3";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { describe, expect, it } from "vitest";
import {
  applyMigrations,
  createPluginStorageStore,
  MIGRATIONS,
  openPluginStorage,
  type PluginDatabase,
} from "../src/store/plugin-storage.js";
import { type StoreHarness, storeContract } from "./store-contract.js";

const START = "2026-12-05T00:00:00.000Z";

storeContract("plugin-storage store", (): StoreHarness => {
  const db = new Database(":memory:");
  applyMigrations(db);
  let clock = START;
  let next = 0;
  return {
    store: createPluginStorageStore({
      db: db as unknown as PluginDatabase,
      now: () => new Date(clock),
      newId: () => `item-${++next}`,
    }),
    advanceClock: () => {
      clock = new Date(Date.parse(clock) + 1000).toISOString();
    },
  };
});

describe("given an install from before the verified-check column", () => {
  it("then loading the plugin adds the column and a verified check keeps its evidence", async () => {
    const { bb, harness } = createFakePluginHost({ pluginId: "thread-inbox" });
    bb.storage.migrate(bb.storage.database(), MIGRATIONS.slice(0, -1));

    const store = openPluginStorage(bb);
    const item = await store.createItem({
      threadId: "thr-1",
      kind: "find",
      text: "The staging health URL returns 503.",
      premise: "the staging health URL is broken",
    });
    const checked = await store.updateItem(item.id, {
      verification: "verified",
      verificationEvidence: "Loaded https://example.test/health: 503.",
    });

    expect(checked.verificationEvidence).toBe(
      "Loaded https://example.test/health: 503.",
    );
    expect((await store.getItem(item.id))?.verification).toBe("verified");

    await harness.lifecycle.dispose();
  });
});
