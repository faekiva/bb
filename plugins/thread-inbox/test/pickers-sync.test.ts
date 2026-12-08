import { describe, expect, it } from "vitest";
import { extractThreadItems } from "../src/extraction/extract.js";
import type { ExtractionDeps } from "../src/extraction/extract.js";
import { createFocusRegistry } from "../src/focus.js";
import { parsePicker } from "../src/pending/picker.js";
import type { PendingPicker } from "../src/pending/picker.js";
import { createPickerSync } from "../src/pending/sync.js";
import type { PickerSource } from "../src/pending/source.js";
import type { InboxStore, Item } from "../src/store/types.js";
import {
  createFakeModel,
  createTestStore,
  modelJson,
  type TestStore,
} from "./fixtures.js";
import {
  askUserQuestionInteraction,
  DATABASE_QUESTION,
  type PickerSpec,
} from "./picker-fixtures.js";

interface Bench {
  store: InboxStore;
  clock: TestStore;
  warnings: string[];
  sync: ReturnType<typeof createPickerSync>;
  setPending(specs: PickerSpec[]): void;
  settle(interaction: Record<string, unknown>): void;
  failList(fail: boolean): void;
  failRead(fail: boolean): void;
  archivedWhen(probe: () => boolean): void;
}

function bench(): Bench {
  const clock = createTestStore();
  const pending = new Map<string, unknown>();
  const settled = new Map<string, unknown>();
  let listFails = false;
  let readFails = false;
  let archivedProbe: () => boolean = () => false;
  const warnings: string[] = [];

  const source: PickerSource = {
    async pending() {
      if (listFails) return null;
      return [...pending.values()].flatMap((interaction) => {
        const picker = parsePicker(interaction);
        return picker === undefined ? [] : [picker];
      });
    },
    async read(_threadId, interactionId) {
      if (readFails) return undefined;
      const interaction = settled.get(interactionId);
      return interaction === undefined
        ? undefined
        : parsePicker(interaction);
    },
  };

  const sync = createPickerSync({
    store: clock.store,
    source,
    log: {
      warn(message) {
        warnings.push(message);
      },
    },
    now: clock.now,
    archived: async () => archivedProbe(),
  });

  return {
    store: clock.store,
    clock,
    warnings,
    sync,
    setPending(specs) {
      pending.clear();
      for (const spec of specs) {
        const interaction = askUserQuestionInteraction(spec);
        pending.set(spec.interactionId, interaction);
        settled.set(spec.interactionId, interaction);
      }
    },
    settle(interaction) {
      const id = (interaction as { id: string }).id;
      pending.delete(id);
      settled.set(id, interaction);
    },
    failList(fail) {
      listFails = fail;
    },
    failRead(fail) {
      readFails = fail;
    },
    archivedWhen(probe) {
      archivedProbe = probe;
    },
  };
}

const openItems = async (store: InboxStore): Promise<Item[]> =>
  store.listItems({ status: "all" });

describe("given a thread with a pending picker and no assistant text", () => {
  it("then each question becomes one blocking Ask carrying its options and the picker's identity", async () => {
    const b = bench();
    b.setPending([DATABASE_QUESTION]);

    const outcome = await b.sync.sync("thr-1");

    expect(outcome).toMatchObject({
      created: 1,
      updated: 0,
      closed: 0,
      failed: false,
    });
    expect(outcome.newBlockers).toEqual([
      {
        itemId: expect.any(String),
        threadId: "thr-1",
        kind: "ask",
        text: "Database",
      },
    ]);

    const items = await openItems(b.store);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      threadId: "thr-1",
      kind: "ask",
      text: "Database",
      blocking: true,
      status: "open",
      picker: { interactionId: "pint_1", questionId: "q0" },
    });
    expect(items[0]?.answers.map((answer) => answer.label)).toEqual([
      "Shared Postgres (Recommended)",
      "Local SQLite",
    ]);
    expect(items[0]?.premise).toBeUndefined();
    expect(items[0]?.detail).toContain(
      "Which database should the migration target?",
    );
  });

  it("then one picker with several questions becomes one Ask each", async () => {
    const b = bench();
    b.setPending([
      {
        interactionId: "pint_9",
        title: "2 questions",
        questions: [
          {
            prompt: "Where should the history live?",
            shortLabel: "History",
            options: [{ value: "q0o0", label: "Postgres" }],
          },
          {
            prompt: "How should it be built?",
            shortLabel: "Process",
            options: [{ value: "q1o0", label: "One change" }],
          },
        ],
      },
    ]);

    const outcome = await b.sync.sync("thr-1");

    expect(outcome.created).toBe(2);
    expect(outcome.newBlockers).toHaveLength(2);
    expect(
      (await openItems(b.store)).map((item) => [
        item.text,
        item.picker?.questionId,
      ]),
    ).toEqual([
      ["History", "q0"],
      ["Process", "q1"],
    ]);
  });
});

describe("given the same picker seen twice", () => {
  it("then a second sync adds no duplicate item and announces no second blocker", async () => {
    const b = bench();
    b.setPending([DATABASE_QUESTION]);

    await b.sync.sync("thr-1");
    const second = await b.sync.sync("thr-1");

    expect(second).toMatchObject({
      created: 0,
      updated: 0,
      closed: 0,
      unchanged: 1,
      failed: false,
    });
    expect(second.newBlockers).toEqual([]);
    expect(await openItems(b.store)).toHaveLength(1);
  });

  it("then two overlapping syncs still leave one item", async () => {
    const b = bench();
    b.setPending([DATABASE_QUESTION]);

    await Promise.all([b.sync.sync("thr-1"), b.sync.sync("thr-1")]);

    expect(await openItems(b.store)).toHaveLength(1);
  });

  it("then a picker whose question text changed is refreshed in place", async () => {
    const b = bench();
    b.setPending([DATABASE_QUESTION]);
    await b.sync.sync("thr-1");

    b.setPending([
      {
        ...DATABASE_QUESTION,
        questions: [
          {
            prompt: "Which database should the migration target?",
            shortLabel: "Target database",
            options: [
              { value: "q0o0", label: "Shared Postgres (Recommended)" },
              { value: "q0o1", label: "Local SQLite" },
            ],
          },
        ],
      },
    ]);

    const outcome = await b.sync.sync("thr-1");

    expect(outcome).toMatchObject({ created: 0, updated: 1 });
    const items = await openItems(b.store);
    expect(items).toHaveLength(1);
    expect(items[0]?.text).toBe("Target database");
  });
});

describe("given a picker the user answered", () => {
  it("then the Ask closes as answered with the answer, once", async () => {
    const b = bench();
    b.setPending([DATABASE_QUESTION]);
    await b.sync.sync("thr-1");

    b.settle(
      askUserQuestionInteraction({
        ...DATABASE_QUESTION,
        status: "resolved",
        answer: "Local SQLite",
      }),
    );

    const outcome = await b.sync.sync("thr-1");

    expect(outcome.closed).toBe(1);
    const items = await openItems(b.store);
    expect(items[0]).toMatchObject({
      status: "closed",
      closure: {
        how: "answered",
        evidence: "answered in the thread: Local SQLite",
      },
    });
    expect(
      (await b.store.listEvents({})).filter(
        (event) => event.kind === "item-closed",
      ),
    ).toEqual([
      expect.objectContaining({
        kind: "item-closed",
        itemId: items[0]?.id,
        reason: "answered in the thread: Local SQLite",
      }),
    ]);

    const again = await b.sync.sync("thr-1");
    expect(again.closed).toBe(0);
    expect(
      (await b.store.listEvents({})).filter(
        (event) => event.kind === "item-closed",
      ),
    ).toHaveLength(1);
  });
});

describe("given a picker that went away without an answer", () => {
  it("then the Ask closes as moot with why", async () => {
    const b = bench();
    b.setPending([DATABASE_QUESTION]);
    await b.sync.sync("thr-1");

    b.settle(
      askUserQuestionInteraction({
        ...DATABASE_QUESTION,
        status: "interrupted",
        statusReason: "timeout",
      }),
    );

    await b.sync.sync("thr-1");

    expect((await openItems(b.store))[0]).toMatchObject({
      status: "closed",
      closure: {
        how: "moot",
        evidence: "the question expired before it was answered",
      },
    });
  });
});

describe("given a picker whose item was already closed", () => {
  it("then a later sync never reopens or duplicates it", async () => {
    const b = bench();
    b.setPending([DATABASE_QUESTION]);
    await b.sync.sync("thr-1");
    const [item] = await openItems(b.store);
    if (item === undefined) throw new Error("expected an item");
    await b.store.closeItem(item.id, { how: "moot", evidence: "closed by hand" });

    await b.sync.sync("thr-1");
    b.clock.advanceDays(1);
    await b.sync.sync("thr-1");

    const items = await openItems(b.store);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      id: item.id,
      status: "closed",
      closure: { how: "moot", evidence: "closed by hand" },
    });
  });
});

describe("given a picker the plugin cannot read", () => {
  it("then a failed pending read changes nothing and says so", async () => {
    const b = bench();
    b.setPending([DATABASE_QUESTION]);
    await b.sync.sync("thr-1");

    b.failList(true);
    const outcome = await b.sync.sync("thr-1");

    expect(outcome.failed).toBe(true);
    expect(await openItems(b.store)).toHaveLength(1);
    expect((await openItems(b.store))[0]?.status).toBe("open");
    expect(b.warnings.join("\n")).toContain("could not be read");
  });

  it("then a settled picker that cannot be read leaves its Ask open", async () => {
    const b = bench();
    b.setPending([DATABASE_QUESTION]);
    await b.sync.sync("thr-1");

    b.setPending([]);
    b.failRead(true);
    const outcome = await b.sync.sync("thr-1");

    expect(outcome.closed).toBe(0);
    expect(outcome.failed).toBe(true);
    expect((await openItems(b.store))[0]?.status).toBe("open");
  });
});

describe("given a thread's open items after a picker was recorded", () => {
  it("then extraction neither rewrites nor closes the picker's Ask, and does not restate it", async () => {
    const b = bench();
    b.setPending([DATABASE_QUESTION]);
    await b.sync.sync("thr-1");
    const [pickerItem] = await openItems(b.store);
    if (pickerItem === undefined) throw new Error("expected an item");

    const model = createFakeModel([
      modelJson({
        items: [
          {
            id: pickerItem.id,
            kind: "ask",
            text: "Database",
            answers: [{ label: "MySQL", text: "Use MySQL.", route: "thread" }],
          },
          { kind: "status", text: "Waiting on the database question." },
        ],
        closed: [{ id: pickerItem.id, how: "answered", evidence: "reply" }],
      }),
    ]);
    const extraction: ExtractionDeps = {
      store: b.store,
      model,
      focus: createFocusRegistry(),
      models: async () => ({
        focused: "test/focused",
        unfocused: "test/unfocused",
      }),
      now: b.clock.now,
    };

    const outcome = await extractThreadItems(extraction, { id: "thr-1", projectId: "p-1" }, "reply");

    const items = await openItems(b.store);
    const still = items.find((item) => item.id === pickerItem.id);
    expect(still).toMatchObject({
      status: "open",
      text: "Database",
      answers: [
        { label: "Shared Postgres (Recommended)", text: "Shared Postgres", route: "thread" },
        { label: "Local SQLite", text: "Local SQLite", route: "thread" },
      ],
    });
    expect(outcome.dropped).toBe(1);
    expect(items.filter((item) => item.kind === "status")).toHaveLength(1);
    expect(model.requests[0]?.prompt).toContain('"waitingPicker": true');
  });
});

describe("given a second interaction that asks the exact same question", () => {
  it("then the new picker is adopted onto the one card instead of adding another", async () => {
    const b = bench();
    b.setPending([DATABASE_QUESTION]);
    await b.sync.sync("thr-1");
    const [first] = await openItems(b.store);

    b.setPending([{ ...DATABASE_QUESTION, interactionId: "pint_2" }]);
    const outcome = await b.sync.sync("thr-1");

    expect(outcome).toMatchObject({ created: 0, updated: 1 });
    expect(outcome.newBlockers).toEqual([]);
    const items = await openItems(b.store);
    expect(items).toHaveLength(1);
    expect(items[0]?.id).toBe(first?.id);
    expect(items[0]?.picker).toEqual({
      interactionId: "pint_2",
      questionId: "q0",
    });
  });

  it("then answering the newer interaction closes that one card", async () => {
    const b = bench();
    b.setPending([DATABASE_QUESTION]);
    await b.sync.sync("thr-1");
    b.setPending([{ ...DATABASE_QUESTION, interactionId: "pint_2" }]);
    await b.sync.sync("thr-1");

    b.settle(
      askUserQuestionInteraction({
        ...DATABASE_QUESTION,
        interactionId: "pint_2",
        status: "resolved",
        answer: "Local SQLite",
      }),
    );
    const outcome = await b.sync.sync("thr-1");

    expect(outcome.closed).toBe(1);
    const items = await openItems(b.store);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      status: "closed",
      closure: {
        how: "answered",
        evidence: "answered in the thread: Local SQLite",
      },
    });
  });
});

describe("given a question whose picker was already answered", () => {
  it("then asking it again is a new card, never a resurrected one", async () => {
    const b = bench();
    b.setPending([DATABASE_QUESTION]);
    await b.sync.sync("thr-1");
    const [answered] = await openItems(b.store);

    b.settle(
      askUserQuestionInteraction({
        ...DATABASE_QUESTION,
        status: "resolved",
        answer: "Local SQLite",
      }),
    );
    await b.sync.sync("thr-1");
    expect((await openItems(b.store))[0]?.status).toBe("closed");

    b.setPending([{ ...DATABASE_QUESTION, interactionId: "pint_3" }]);
    const outcome = await b.sync.sync("thr-1");

    expect(outcome.created).toBe(1);
    const items = await openItems(b.store);
    expect(items).toHaveLength(2);
    const [settled, fresh] = items;
    expect(settled?.id).toBe(answered?.id);
    expect(settled?.status).toBe("closed");
    expect(fresh?.status).toBe("open");
    expect(fresh?.picker?.interactionId).toBe("pint_3");
    expect(
      (await b.store.listEvents({})).filter(
        (event) => event.kind === "item-reopened",
      ),
    ).toEqual([]);
  });
});

describe("given a thread that is archived when its picker is read", () => {
  it("then the sync records nothing and announces nothing", async () => {
    const b = bench();
    b.setPending([DATABASE_QUESTION]);
    b.archivedWhen(() => true);

    const outcome = await b.sync.sync("thr-1");

    expect(outcome).toMatchObject({ created: 0, updated: 0, closed: 0 });
    expect(outcome.newBlockers).toEqual([]);
    expect(await openItems(b.store)).toEqual([]);
    expect(await b.store.listEvents({})).toEqual([]);
  });
});

describe("given a thread archived while its picker was being reconciled", () => {
  it("then the Ask the pass wrote is closed as archived", async () => {
    const b = bench();
    b.setPending([DATABASE_QUESTION]);
    let probes = 0;
    b.archivedWhen(() => {
      probes += 1;
      return probes > 1;
    });

    const outcome = await b.sync.sync("thr-1");

    expect(outcome.created).toBe(1);
    expect(outcome.closed).toBe(1);
    expect(outcome.newBlockers).toEqual([]);
    const [item] = await openItems(b.store);
    expect(item).toMatchObject({
      status: "closed",
      closure: { how: "archived", evidence: "thread archived" },
    });
  });
});
