import { describe, expect, it, vi } from "vitest";
import { createFindFiler } from "../src/filing/filer.js";
import type { FilingHost } from "../src/filing/host-client.js";
import type { PlanDestination } from "../src/filing/types.js";
import { createMemoryStore } from "../src/store/memory.js";
import type { ChangelogEvent, InboxStore, Item } from "../src/store/types.js";
import type { FilingWorld } from "../src/filing/resolve.js";
import type { WorldLookup } from "../src/filing/world.js";

const AT = new Date("2026-01-01T00:00:00.000Z");

const PLAN: PlanDestination = {
  kind: "plan",
  hostId: "host-1",
  root: "/repo",
  plan: "thread-triage",
  node: "TT1",
  label: "thread-triage/TT1",
};

const WORLD: FilingWorld = {
  hostId: "host-1",
  workspacePath: "/repo/plugins/x",
  substrate: { root: "/repo", plans: [{ slug: "thread-triage", nodes: ["TT1"] }] },
  repo: {
    root: "/repo",
    forge: "forgejo",
    host: "mira.example.test",
    repo: "faekiva/monorepo",
    problem: null,
  },
  store: { state: "reachable", reason: null },
};

interface FilerOptions {
  breakAppend?: boolean;
  createPlanTask?: FilingHost["createPlanTask"];
  world?: WorldLookup;
}

interface Fixture {
  store: InboxStore;
  item: Item;
  events: ChangelogEvent[];
  warn: ReturnType<typeof vi.fn>;
  changed: ReturnType<typeof vi.fn>;
  createPlanTask: FilingHost["createPlanTask"];
  file: ReturnType<typeof createFindFiler>["file"];
}

async function fixture(options: FilerOptions = {}): Promise<Fixture> {
  const base = createMemoryStore({
    now: () => AT,
    newId: (() => {
      let next = 0;
      return () => `id-${++next}`;
    })(),
  });
  const events: ChangelogEvent[] = [];
  const store: InboxStore = {
    ...base,
    async appendEvent(input) {
      if (options.breakAppend === true) {
        throw new Error("the item database is gone");
      }
      const event = await base.appendEvent(input);
      events.push(event);
      return event;
    },
  };
  const item = await base.createItem({
    threadId: "thr-1",
    kind: "find",
    text: "The thread-triage TT1 gate never runs the lint step.",
  });
  const createPlanTask =
    options.createPlanTask ??
    (vi.fn(async () => ({ taskId: "raikou" })) as unknown as FilingHost["createPlanTask"]);
  const warn = vi.fn();
  const changed = vi.fn();
  const filer = createFindFiler({
    store,
    host: {
      createPlanTask,
      createStoreTask: async () => ({ taskId: "mew" }),
      createIssue: async () => ({
        url: "https://mira.example.test/faekiva/monorepo/issues/7",
      }),
    },
    worlds: {
      worldFor: async () => options.world ?? { world: WORLD, reason: null },
    },
    threads: { title: async () => "Migrate to Postgres" },
    settings: { get: async () => ({ filingActor: "kiva" }) },
    log: { warn },
    now: () => AT,
    changed,
  });
  return { store: base, item, events, warn, changed, createPlanTask, file: filer.file };
}

describe("given a Find whose press files it", () => {
  it("then it records the destination and closes the item as handled", async () => {
    const { store, item, events, changed, file } = await fixture();

    const filed = await file({ itemId: item.id, destination: PLAN });

    expect(filed).toEqual({
      destination: PLAN,
      reference: { kind: "task", taskId: "raikou" },
      filedAt: AT.toISOString(),
    });
    expect(events.map((event) => event.kind)).toEqual(["find-filed"]);
    expect(events[0]?.reason).toBe("Filed in thread-triage/TT1 as task raikou");
    expect(await store.getItem(item.id)).toMatchObject({
      status: "closed",
      closure: { how: "handled", evidence: "Filed in thread-triage/TT1 as task raikou" },
    });
    expect(changed).toHaveBeenCalledTimes(1);
  });
});

describe("given a press the machine refuses", () => {
  it("then nothing was filed is the truth it tells", async () => {
    const { store, item, events, changed, warn, file } = await fixture({
      createPlanTask: (async () => {
        throw new Error("ws new refused to file it: unknown <phase>");
      }) as unknown as FilingHost["createPlanTask"],
    });

    await expect(file({ itemId: item.id, destination: PLAN })).rejects.toThrow(
      "nothing was filed: ws new refused to file it: unknown <phase>",
    );

    expect(events).toEqual([]);
    expect((await store.getItem(item.id))?.status).toBe("open");
    expect(changed).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("could not file"),
    );
  });
});

describe("given a press that filed the task but could not record it", () => {
  it("then it never claims nothing was filed, and names where it landed", async () => {
    const { item, warn, file } = await fixture({ breakAppend: true });

    await expect(file({ itemId: item.id, destination: PLAN })).rejects.toThrow(
      "Filed in thread-triage/TT1 as task raikou, but recording it failed: the item database is gone",
    );
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("but could not record it"),
    );
  });
});

describe("given a press with no destination at all", () => {
  it("then it refuses with the reason instead of filing", async () => {
    const { item, file, createPlanTask } = await fixture();

    await expect(
      file({
        itemId: item.id,
        destination: {
          kind: "unavailable",
          reason: "cannot tell where to file it: kubectl not found",
        },
      }),
    ).rejects.toThrow("cannot tell where to file it: kubectl not found");
    expect(createPlanTask).not.toHaveBeenCalled();
  });
});
