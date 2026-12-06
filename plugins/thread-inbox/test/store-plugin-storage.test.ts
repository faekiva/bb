import Database from "better-sqlite3";
import {
  applyMigrations,
  createPluginStorageStore,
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
