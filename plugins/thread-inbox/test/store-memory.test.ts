import { createMemoryStore } from "../src/store/memory.js";
import { type StoreHarness, storeContract } from "./store-contract.js";

const START = "2026-12-05T00:00:00.000Z";

storeContract("in-memory store", (): StoreHarness => {
  let clock = START;
  let next = 0;
  return {
    store: createMemoryStore({
      now: () => new Date(clock),
      newId: () => `item-${++next}`,
    }),
    advanceClock: () => {
      clock = new Date(Date.parse(clock) + 1000).toISOString();
    },
  };
});
