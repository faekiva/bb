import { describe, expect, it } from "vitest";
import {
  createShelfState,
  dueResurfacings,
  isResurfaceDay,
  localDay,
  shelfAsk,
  shelvedThreadsOf,
} from "../src/sweep/shelf.js";
import {
  EMPTY_SWEEP_STATE,
  type StoredSweepState,
} from "../src/sweep/types.js";
import { createMemoryStore } from "../src/store/memory.js";
import { SWEEP_START } from "./sweep-fixtures.js";

const TUESDAY = new Date("2026-12-08T09:00:00-06:00");
const MONDAY = new Date("2026-12-07T09:00:00-06:00");

function shelved(
  threadId: string,
  title: string,
  shelvedAt = SWEEP_START,
) {
  return { threadId, title, shelvedAt };
}

describe("given shelved threads and a clock", () => {
  it("then only Tuesday brings the question, with Keep shelved, Unshelve and Archive", () => {
    expect(isResurfaceDay(TUESDAY)).toBe(true);
    expect(isResurfaceDay(MONDAY)).toBe(false);

    const monday = dueResurfacings({
      now: MONDAY,
      shelved: new Map([["thr-1", shelved("thr-1", "Parked work")]]),
      resurfacing: [],
      resurfacedOn: {},
    });
    expect(monday.resurfacing).toEqual([]);

    const tuesday = dueResurfacings({
      now: TUESDAY,
      shelved: new Map([["thr-1", shelved("thr-1", "Parked work")]]),
      resurfacing: [],
      resurfacedOn: {},
    });
    expect(tuesday.added).toBe(1);
    expect(tuesday.resurfacing).toEqual([
      {
        threadId: "thr-1",
        title: "Parked work",
        shelvedAt: SWEEP_START,
        ask: shelfAsk(),
      },
    ]);
    expect(tuesday.resurfacing[0]?.ask.text).toBe("still want this?");
    expect(tuesday.resurfacing[0]?.ask.actions.map((a) => a.label)).toEqual([
      "Keep shelved",
      "Unshelve",
      "Archive",
    ]);
    expect(tuesday.resurfacedOn["thr-1"]).toBe(localDay(TUESDAY));
  });

  it("then it asks once that Tuesday, and again the next Tuesday", () => {
    const first = dueResurfacings({
      now: TUESDAY,
      shelved: new Map([["thr-1", shelved("thr-1", "Parked work")]]),
      resurfacing: [],
      resurfacedOn: {},
    });

    const sameDay = dueResurfacings({
      now: new Date("2026-12-08T18:00:00-06:00"),
      shelved: new Map([["thr-1", shelved("thr-1", "Parked work")]]),
      resurfacing: [],
      resurfacedOn: first.resurfacedOn,
    });
    expect(sameDay.added).toBe(0);
    expect(sameDay.resurfacing).toEqual([]);

    const nextWeek = dueResurfacings({
      now: new Date("2026-12-15T09:00:00-06:00"),
      shelved: new Map([["thr-1", shelved("thr-1", "Parked work")]]),
      resurfacing: [],
      resurfacedOn: first.resurfacedOn,
    });
    expect(nextWeek.added).toBe(1);
  });

  it("then an unpressed question stays put and a shelved thread that went away drops out", () => {
    const existing = dueResurfacings({
      now: TUESDAY,
      shelved: new Map([
        ["thr-1", shelved("thr-1", "Parked work")],
        ["thr-2", shelved("thr-2", "Other work")],
      ]),
      resurfacing: [],
      resurfacedOn: {},
    });

    const wednesday = dueResurfacings({
      now: new Date("2026-12-09T09:00:00-06:00"),
      shelved: new Map([["thr-1", shelved("thr-1", "Parked work")]]),
      resurfacing: existing.resurfacing,
      resurfacedOn: existing.resurfacedOn,
    });

    expect(wednesday.resurfacing.map((entry) => entry.threadId)).toEqual([
      "thr-1",
    ]);
    expect(wednesday.resurfacedOn).toEqual({
      "thr-1": localDay(TUESDAY),
    });
  });
});

describe("given the changelog of shelving", () => {
  it("then the newest event per thread decides whether it is shelved", () => {
    const events = [
      {
        id: "e3",
        seq: 3,
        at: SWEEP_START,
        kind: "thread-unshelved" as const,
        threadId: "thr-1",
        reason: "unshelved",
      },
      {
        id: "e2",
        seq: 2,
        at: SWEEP_START,
        kind: "thread-shelved" as const,
        threadId: "thr-1",
        reason: "shelved",
      },
      {
        id: "e1",
        seq: 1,
        at: SWEEP_START,
        kind: "thread-shelved" as const,
        threadId: "thr-2",
        reason: "shelved",
      },
    ];

    const shelved = shelvedThreadsOf(
      events,
      new Map([
        ["thr-1", "Back to Postgres"],
        ["thr-2", "Parked work"],
      ]),
    );

    expect([...shelved.keys()]).toEqual(["thr-2"]);
    expect(shelved.get("thr-2")?.title).toBe("Parked work");
  });
});

describe("given shelf state backed by the changelog and plugin storage", () => {
  function harness() {
    const store = createMemoryStore();
    let state: StoredSweepState = { ...EMPTY_SWEEP_STATE };
    const shelf = createShelfState({
      store,
      state: {
        read: async () => state,
        write: async (next) => {
          state = next;
        },
      },
    });
    return {
      store,
      shelf,
      state: () => state,
      setState: (next: StoredSweepState) => {
        state = next;
      },
    };
  }

  it("then shelving records the existing event and drops the stale question", async () => {
    const test = harness();
    test.setState({
      ranAt: SWEEP_START,
      held: [],
      resurfacing: [
        {
          threadId: "thr-1",
          title: "Parked work",
          shelvedAt: SWEEP_START,
          ask: shelfAsk(),
        },
      ],
      resurfacedOn: { "thr-1": "2026-12-08" },
    });

    const recorded = await test.shelf.recordShelved(
      "thr-1",
      new Map([["thr-1", "Parked work"]]),
    );

    expect(recorded).toBe(true);
    expect((await test.store.listEvents()).map((event) => event.kind)).toEqual([
      "thread-shelved",
    ]);
    expect(test.state().resurfacing).toEqual([]);
    expect(test.state().resurfacedOn).toEqual({});
  });

  it("then shelving twice records one event and unshelving records the other", async () => {
    const test = harness();
    const titles = new Map([["thr-1", "Parked work"]]);

    expect(await test.shelf.recordShelved("thr-1", titles)).toBe(true);
    expect(await test.shelf.recordShelved("thr-1", titles)).toBe(false);
    expect((await test.shelf.shelved(titles)).has("thr-1")).toBe(true);
    expect(await test.shelf.recordUnshelved("thr-1")).toBe(true);
    expect(await test.shelf.recordUnshelved("thr-1")).toBe(false);
    expect((await test.shelf.shelved(titles)).has("thr-1")).toBe(false);

    expect(
      (await test.store.listEvents()).map((event) => event.kind).sort(),
    ).toEqual(["thread-shelved", "thread-unshelved"]);
  });
});
