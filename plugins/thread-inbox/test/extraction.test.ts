import { describe, expect, it } from "vitest";
import {
  type ExtractionDeps,
  extractThreadItems,
} from "../src/extraction/extract.js";
import { createFocusRegistry, type FocusRegistry } from "../src/focus.js";
import type { ExtractionModels } from "../src/settings.js";
import { ITEM_KINDS, type InboxStore } from "../src/store/types.js";
import {
  createFakeModel,
  createTestStore,
  type FakeModel,
  modelJson,
  SIX_KINDS_REPLY,
  type TestStore,
} from "./fixtures.js";

const TARGET = { id: "thr-1", projectId: "proj-1", title: "Ship the inbox" };
const MODELS: ExtractionModels = {
  focused: "test/focused",
  unfocused: "test/unfocused",
};

interface Harness extends TestStore {
  store: InboxStore;
  model: FakeModel;
  focus: FocusRegistry;
  deps: ExtractionDeps;
  warnings: string[];
}

function harness(
  replies: string[],
  options: { focused?: boolean; models?: ExtractionModels } = {},
): Harness {
  const testStore = createTestStore();
  const model = createFakeModel(replies);
  const focus = createFocusRegistry();
  if (options.focused === true) {
    focus.report({ windowId: "win-1", threadId: TARGET.id });
  }
  const warnings: string[] = [];
  const deps: ExtractionDeps = {
    store: testStore.store,
    model,
    focus,
    models: async () => options.models ?? MODELS,
    now: testStore.now,
    log: {
      warn(message) {
        warnings.push(message);
      },
    },
  };
  return { ...testStore, model, focus, deps, warnings };
}

describe("given a reply that asks, offers, needs the user, finds something, says where it stands and names a pull request", () => {
  it("then one extraction stores every one of the six kinds", async () => {
    const bench = harness([SIX_KINDS_REPLY]);

    const outcome = await extractThreadItems(
      bench.deps,
      TARGET,
      "Where should the migration point?",
    );

    expect(outcome.ran).toBe(true);
    expect(outcome.created).toBe(ITEM_KINDS.length);
    const items = await bench.store.listItems({ status: "all" });
    expect(items.map((item) => item.kind).sort()).toEqual(
      [...ITEM_KINDS].sort(),
    );
    const byKind = new Map(items.map((item) => [item.kind, item]));
    expect(byKind.get("ask")?.blocking).toBe(true);
    expect(byKind.get("ask")?.answers[0]?.label).toBe("Postgres");
    expect(byKind.get("offer")?.answers[0]?.route).toBe("child");
    expect(byKind.get("find")?.premise).toBe(
      "the staging health URL is broken",
    );
    expect(byKind.get("find")?.verification).toBe("unverified");
    expect(byKind.get("status")?.text).toContain("blocked");
    expect(byKind.get("pr")?.text).toContain("forgejo.example");
  });

  it("then a seventh kind, a shelved thread and the changelog never reach the store", async () => {
    const bench = harness([
      modelJson({
        items: [
          { kind: "bug", text: "The loader leaks a file handle." },
          { kind: "shelved", text: "Shelved until next month." },
          { kind: "changelog", text: "Item closed." },
          { kind: "ask", text: "Should I keep going?" },
        ],
      }),
    ]);

    const outcome = await extractThreadItems(bench.deps, TARGET, "reply");

    expect(outcome.dropped).toBe(3);
    expect(outcome.created).toBe(1);
    expect(
      (await bench.store.listItems({ status: "all" })).map((item) => item.kind),
    ).toEqual(["ask"]);
    expect(bench.warnings.join("\n")).toContain("dropped 3 unusable entries");
  });
});

describe("given a thread with an open offer and a reply that asks and offers", () => {
  it("then it adds both and carries the unmentioned offer over", async () => {
    const bench = harness([
      modelJson({
        items: [
          {
            kind: "ask",
            text: "Which database should we use?",
            blocking: true,
          },
          { kind: "offer", text: "I can file the crash bug too." },
        ],
      }),
    ]);
    const docs = await bench.store.createItem({
      threadId: TARGET.id,
      kind: "offer",
      text: "Update the docs",
    });
    bench.advanceDays(3);

    const outcome = await extractThreadItems(
      bench.deps,
      TARGET,
      "Which database should we use? I can file the crash bug too.",
    );

    expect(outcome.created).toBe(2);
    expect(outcome.carriedOver).toBe(1);
    const prompt = bench.model.requests[0]?.prompt ?? "";
    expect(prompt).toContain("Which database should we use? I can file");
    expect(prompt).toContain(docs.id);
    expect(prompt).toContain("Update the docs");

    const carried = await bench.store.getItem(docs.id);
    expect(carried?.status).toBe("open");
    expect(carried?.lastSeenAt).toBe(bench.now().toISOString());
    expect(
      (await bench.store.listItems({ threadId: TARGET.id })).map(
        (item) => item.text,
      ),
    ).toEqual([
      "Update the docs",
      "Which database should we use?",
      "I can file the crash bug too.",
    ]);
  });
});

describe("given a reply whose fields disagree with the kinds", () => {
  it("then only an ask or a your-task can be blocking", async () => {
    const bench = harness([
      modelJson({
        items: [
          { kind: "ask", text: "Which branch?", blocking: true },
          { kind: "offer", text: "Shall I tidy the docs?", blocking: true },
          { kind: "find", text: "The badge 404s.", blocking: true },
          { kind: "status", text: "Half done.", blocking: true },
          { kind: "pr", text: "Opened #7.", blocking: true },
          { kind: "your-task", text: "Create a token.", blocking: true },
        ],
      }),
    ]);

    await extractThreadItems(bench.deps, TARGET, "reply");

    const items = await bench.store.listItems({ status: "all" });
    const blocking = Object.fromEntries(
      items.map((item) => [item.kind, item.blocking]),
    );
    expect(blocking).toEqual({
      ask: true,
      offer: false,
      find: false,
      status: false,
      pr: false,
      "your-task": true,
    });
  });
});

describe("given an item resting on a claim about the world", () => {
  it("then a rewritten claim is unverified again, without the old check's evidence", async () => {
    const bench = harness([]);
    const find = await bench.store.createItem({
      threadId: TARGET.id,
      kind: "find",
      text: "The deploy script fails on a clean checkout.",
      premise: "the deploy script crashes",
    });
    await bench.store.updateItem(find.id, {
      verification: "verified",
      verificationEvidence: "Ran the deploy script on a clean checkout: it crashed.",
    });
    const model = createFakeModel([
      modelJson({
        items: [
          {
            id: find.id,
            kind: "find",
            text: "The deploy script fails on a clean checkout.",
            premise: "the deploy script fails on a clean checkout",
          },
        ],
      }),
    ]);

    await extractThreadItems({ ...bench.deps, model }, TARGET, "reply");

    const rewritten = await bench.store.getItem(find.id);
    expect(rewritten?.premise).toBe(
      "the deploy script fails on a clean checkout",
    );
    expect(rewritten?.verification).toBe("unverified");
    expect(rewritten?.verificationEvidence).toBeUndefined();
    expect((await bench.store.getItem(find.id))?.verificationEvidence).toBeUndefined();
  });

  it("then a claim the reply restates keeps the evidence its check earned", async () => {
    const bench = harness([]);
    const find = await bench.store.createItem({
      threadId: TARGET.id,
      kind: "find",
      text: "The deploy script fails on a clean checkout.",
      premise: "the deploy script crashes",
    });
    const evidence = "Ran the deploy script on a clean checkout: it crashed.";
    await bench.store.updateItem(find.id, {
      verification: "verified",
      verificationEvidence: evidence,
    });
    const model = createFakeModel([
      modelJson({
        items: [
          {
            id: find.id,
            kind: "find",
            text: "The deploy script crashes on a clean checkout.",
            premise: "the deploy script crashes",
          },
        ],
      }),
    ]);

    await extractThreadItems({ ...bench.deps, model }, TARGET, "reply");

    const rewritten = await bench.store.getItem(find.id);
    expect(rewritten?.text).toBe("The deploy script crashes on a clean checkout.");
    expect(rewritten?.verification).toBe("verified");
    expect(rewritten?.verificationEvidence).toBe(evidence);
  });

  it("then a new claim starts unverified", async () => {
    const bench = harness([
      modelJson({
        items: [
          {
            kind: "find",
            text: "The badge 404s.",
            premise: "the README badge URL is dead",
          },
        ],
      }),
    ]);

    await extractThreadItems(bench.deps, TARGET, "reply");

    const [item] = await bench.store.listItems();
    expect(item?.verification).toBe("unverified");
    expect(item?.premise).toBe("the README badge URL is dead");
  });
});

describe("given a rewrite that leaves fields out", () => {
  it("then the item's blocking and answers survive", async () => {
    const bench = harness([]);
    const ask = await bench.store.createItem({
      threadId: TARGET.id,
      kind: "ask",
      text: "Which database?",
      blocking: true,
      answers: [
        { label: "Postgres", text: "Use the shared Postgres.", route: "thread" },
      ],
    });
    const model = createFakeModel([
      modelJson({
        items: [
          {
            id: ask.id,
            kind: "ask",
            text: "Which database should the migration use?",
          },
        ],
      }),
    ]);

    await extractThreadItems({ ...bench.deps, model }, TARGET, "reply");

    const rewritten = await bench.store.getItem(ask.id);
    expect(rewritten?.text).toBe("Which database should the migration use?");
    expect(rewritten?.blocking).toBe(true);
    expect(rewritten?.answers).toEqual(ask.answers);
  });
});

describe("given a reply that answers one open item and mentions nothing else", () => {
  it("then that item closes and the unmentioned one stays open", async () => {
    const bench = harness([]);
    const answered = await bench.store.createItem({
      threadId: TARGET.id,
      kind: "ask",
      text: "Which database?",
    });
    const untouched = await bench.store.createItem({
      threadId: TARGET.id,
      kind: "offer",
      text: "Update the docs",
    });
    const model = createFakeModel([
      modelJson({
        closed: [
          {
            id: answered.id,
            how: "answered",
            evidence: "the reply names the shared Postgres",
          },
        ],
      }),
    ]);

    const outcome = await extractThreadItems(
      { ...bench.deps, model },
      TARGET,
      "The shared Postgres it is.",
    );

    expect(outcome.closed).toBe(1);
    const closed = await bench.store.getItem(answered.id);
    expect(closed?.status).toBe("closed");
    expect(closed?.closure?.how).toBe("answered");
    expect(closed?.closure?.evidence).toBe(
      "the reply names the shared Postgres",
    );
    expect((await bench.store.getItem(untouched.id))?.status).toBe("open");
    expect(
      await bench.store.listEvents({
        threadId: TARGET.id,
        kinds: ["item-closed"],
      }),
    ).toEqual([
      expect.objectContaining({
        itemId: answered.id,
        reason: "the reply names the shared Postgres",
      }),
    ]);
  });

  it("then a closure the reply cannot support is dropped", async () => {
    const bench = harness([]);
    const open = await bench.store.createItem({
      threadId: TARGET.id,
      kind: "offer",
      text: "Update the docs",
    });
    const model = createFakeModel([
      modelJson({ closed: [{ id: open.id, how: "moot" }] }),
    ]);

    const outcome = await extractThreadItems(
      { ...bench.deps, model },
      TARGET,
      "Something unrelated.",
    );

    expect(outcome.dropped).toBe(1);
    expect(outcome.closed).toBe(0);
    expect((await bench.store.getItem(open.id))?.status).toBe("open");
    expect(
      (await bench.store.listEvents({ kinds: ["item-closed"] })),
    ).toEqual([]);
  });

  it("then a closure naming an item that is not open changes nothing", async () => {
    const bench = harness([
      modelJson({ closed: [{ id: "item-missing", how: "handled" }] }),
    ]);

    const outcome = await extractThreadItems(bench.deps, TARGET, "reply");

    expect(outcome.closed).toBe(0);
    expect(await bench.store.listItems({ status: "all" })).toEqual([]);
  });
});

describe("given a reply that shows open work handled", () => {
  it("then the item closes itself with how it ended", async () => {
    const bench = harness([]);
    const offer = await bench.store.createItem({
      threadId: TARGET.id,
      kind: "offer",
      text: "Update the docs",
    });
    const model = createFakeModel([
      modelJson({
        closed: [
          { id: offer.id, how: "handled", evidence: "the docs commit is in" },
        ],
      }),
    ]);

    await extractThreadItems({ ...bench.deps, model }, TARGET, "reply");

    const closed = await bench.store.getItem(offer.id);
    expect(closed?.closure?.how).toBe("handled");
    expect(
      await bench.store.listItems({ threadId: TARGET.id }),
    ).toEqual([]);
  });
});

describe("given an open offer the user walked past", () => {
  it("then thirty days and an unrelated reply leave it open", async () => {
    const bench = harness([
      modelJson({ items: [{ kind: "ask", text: "Should I rename it?" }] }),
    ]);
    const offer = await bench.store.createItem({
      threadId: TARGET.id,
      kind: "offer",
      text: "I can also tidy the docs.",
    });
    bench.advanceDays(30);

    const outcome = await extractThreadItems(
      bench.deps,
      TARGET,
      "Should I rename the migration file?",
    );

    expect(outcome.carriedOver).toBe(1);
    expect((await bench.store.getItem(offer.id))?.status).toBe("open");
    expect(
      await bench.store.listEvents({ kinds: ["item-closed"] }),
    ).toEqual([]);
    expect(
      await bench.store.listEvents({ kinds: ["thread-archived"] }),
    ).toEqual([]);
  });
});

describe("given a thread whose status line moves on", () => {
  it("then one status stays open per extraction", async () => {
    const bench = harness([
      modelJson({
        items: [
          { kind: "status", text: "Waiting on the database choice." },
          { kind: "status", text: "Blocked on the database choice." },
        ],
      }),
    ]);

    await extractThreadItems(bench.deps, TARGET, "reply");

    const statuses = await bench.store.listItems({
      threadId: TARGET.id,
      kinds: ["status"],
    });
    expect(statuses.map((item) => item.text)).toEqual([
      "Blocked on the database choice.",
    ]);
  });

  it("then a later status rewrites the one before it in place", async () => {
    const bench = harness([
      modelJson({
        items: [{ kind: "status", text: "Migration is ready to run." }],
      }),
    ]);
    const before = await bench.store.createItem({
      threadId: TARGET.id,
      kind: "status",
      text: "Blocked on the database choice.",
    });

    const outcome = await extractThreadItems(bench.deps, TARGET, "reply");

    expect(outcome.created).toBe(0);
    expect(outcome.updated).toBe(1);
    expect(outcome.closed).toBe(0);
    const same = await bench.store.getItem(before.id);
    expect(same?.status).toBe("open");
    expect(same?.text).toBe("Migration is ready to run.");
    const open = await bench.store.listItems({ kinds: ["status"] });
    expect(open.map((item) => item.id)).toEqual([before.id]);
    expect(await bench.store.listEvents({ kinds: ["item-closed"] })).toEqual(
      [],
    );
  });

  it("then two consecutive extractions leave one status id and no superseded close", async () => {
    const bench = harness([
      modelJson({
        items: [{ kind: "status", text: "The migration script is written." }],
      }),
      modelJson({
        items: [{ kind: "status", text: "The migration has run on staging." }],
      }),
    ]);

    await extractThreadItems(bench.deps, TARGET, "reply");
    const first = await bench.store.listItems({ kinds: ["status"] });
    bench.advanceDays(1);
    const second = await extractThreadItems(bench.deps, TARGET, "reply");

    expect(second.created).toBe(0);
    const statuses = await bench.store.listItems({ kinds: ["status"] });
    expect(statuses).toHaveLength(1);
    expect(statuses[0]?.id).toBe(first[0]?.id);
    expect(statuses[0]?.text).toBe("The migration has run on staging.");
    expect(statuses[0]?.lastSeenAt).toBe(bench.now().toISOString());
    expect(await bench.store.listEvents({ kinds: ["item-closed"] })).toEqual(
      [],
    );
    expect(
      await bench.store.listEvents({ kinds: ["item-created"] }),
    ).toHaveLength(1);
  });

  it("then a second open status left by an old extraction is retired", async () => {
    const bench = harness([
      modelJson({
        items: [{ kind: "status", text: "Migration is ready to run." }],
      }),
    ]);
    const keep = await bench.store.createItem({
      threadId: TARGET.id,
      kind: "status",
      text: "Blocked on the database choice.",
    });
    const stale = await bench.store.createItem({
      threadId: TARGET.id,
      kind: "status",
      text: "An older status line.",
    });

    const outcome = await extractThreadItems(bench.deps, TARGET, "reply");

    expect(outcome.closed).toBe(1);
    expect((await bench.store.getItem(keep.id))?.status).toBe("open");
    const retired = await bench.store.getItem(stale.id);
    expect(retired?.status).toBe("closed");
    expect(retired?.closure?.evidence).toBe(
      "superseded by a newer status line",
    );
    expect(
      (await bench.store.listItems({ kinds: ["status"] })).map(
        (item) => item.text,
      ),
    ).toEqual(["Migration is ready to run."]);
  });
});

describe("given the same reply extracted twice", () => {
  it("then the second run rewrites the items instead of duplicating them", async () => {
    const bench = harness([SIX_KINDS_REPLY, SIX_KINDS_REPLY]);

    await extractThreadItems(bench.deps, TARGET, "reply");
    const outcome = await extractThreadItems(bench.deps, TARGET, "reply");

    expect(outcome.created).toBe(0);
    expect(outcome.updated).toBe(ITEM_KINDS.length);
    expect(await bench.store.listItems({ status: "all" })).toHaveLength(
      ITEM_KINDS.length,
    );
  });
});

describe("given a model answer that is not extractable JSON", () => {
  it("then nothing changes and the failure is logged", async () => {
    const bench = harness(["I could not decide, sorry."]);

    const outcome = await extractThreadItems(bench.deps, TARGET, "reply");

    expect(outcome.ran).toBe(false);
    expect(await bench.store.listItems({ status: "all" })).toEqual([]);
    expect(bench.warnings.join("\n")).toContain("no usable JSON");
  });
});

describe("given two threads with different focus", () => {
  it("then each extracts on the model the settings pair names", async () => {
    const focused = harness([SIX_KINDS_REPLY], { focused: true });
    const unfocused = harness([SIX_KINDS_REPLY]);

    await extractThreadItems(focused.deps, TARGET, "reply");
    await extractThreadItems(unfocused.deps, TARGET, "reply");

    expect(focused.model.requests[0]?.model).toBe(MODELS.focused);
    expect(unfocused.model.requests[0]?.model).toBe(MODELS.unfocused);
  });
});

describe("given an empty reply", () => {
  it("then no model call is made", async () => {
    const bench = harness([]);

    const outcome = await extractThreadItems(bench.deps, TARGET, "   ");

    expect(outcome.ran).toBe(false);
    expect(bench.model.requests).toEqual([]);
  });
});

describe("given a reply that blocks on an answer and on a token", () => {
  it("then the extraction reports those two as the blockers a push would announce", async () => {
    const bench = harness([SIX_KINDS_REPLY]);

    const outcome = await extractThreadItems(bench.deps, TARGET, "reply");

    expect(outcome.newBlockers.map((blocker) => blocker.kind)).toEqual([
      "ask",
      "your-task",
    ]);
    expect(outcome.newBlockers.every((b) => b.threadId === TARGET.id)).toBe(
      true,
    );
    expect(outcome.newBlockers.map((blocker) => blocker.text)).toEqual([
      "Which database should the migration target?",
      "Create a read-only database token.",
    ]);
  });

  it("then an ask the reply does not call blocking is not a blocker", async () => {
    const bench = harness([
      modelJson({
        items: [
          { kind: "ask", text: "Want me to also tidy the docs?" },
          { kind: "offer", text: "I can tidy the docs.", blocking: true },
        ],
      }),
    ]);

    const outcome = await extractThreadItems(bench.deps, TARGET, "reply");

    expect(outcome.newBlockers).toEqual([]);
  });
});

describe("given an item that was already blocking before this extraction", () => {
  it("then a rewrite that leaves it blocking reports no new blocker", async () => {
    const bench = harness([SIX_KINDS_REPLY, SIX_KINDS_REPLY]);

    const first = await extractThreadItems(bench.deps, TARGET, "reply");
    const second = await extractThreadItems(bench.deps, TARGET, "reply");

    expect(first.newBlockers).toHaveLength(2);
    expect(second.newBlockers).toEqual([]);
  });

  it("then an item that only now becomes blocking is reported once", async () => {
    const bench = harness([
      modelJson({ items: [{ kind: "ask", text: "Which database?" }] }),
      modelJson({
        items: [
          {
            id: "item-1",
            kind: "ask",
            text: "Which database?",
            blocking: true,
          },
        ],
      }),
      modelJson({
        items: [
          {
            id: "item-1",
            kind: "ask",
            text: "Which database?",
            blocking: true,
          },
        ],
      }),
    ]);

    const created = await extractThreadItems(bench.deps, TARGET, "reply");
    const blocking = await extractThreadItems(bench.deps, TARGET, "reply");
    const again = await extractThreadItems(bench.deps, TARGET, "reply");

    expect(created.newBlockers).toEqual([]);
    expect(blocking.newBlockers.map((blocker) => blocker.itemId)).toEqual([
      "item-1",
    ]);
    expect(again.newBlockers).toEqual([]);
  });
});

describe("given a reply that restates an ask it just closed", () => {
  it("then the card stays closed and nothing is created or reopened", async () => {
    const bench = harness([]);
    const answered = await bench.store.createItem({
      threadId: TARGET.id,
      kind: "ask",
      text: "Which database should the migration use?",
      blocking: true,
    });
    const model = createFakeModel([
      modelJson({
        closed: [
          {
            id: answered.id,
            how: "answered",
            evidence: "the reply names the shared Postgres",
          },
        ],
        items: [
          { kind: "ask", text: "Which database should the migration use?" },
          { kind: "status", text: "The migration runs on the shared Postgres." },
        ],
      }),
    ]);

    const outcome = await extractThreadItems(
      { ...bench.deps, model },
      TARGET,
      "The shared Postgres it is.",
    );

    expect(outcome.created).toBe(1);
    expect(outcome.restated).toBe(1);
    expect(outcome.reopened).toBe(0);
    expect(
      await bench.store.listItems({ threadId: TARGET.id, kinds: ["ask"] }),
    ).toEqual([]);
    const stored = await bench.store.getItem(answered.id);
    expect(stored?.status).toBe("closed");
    expect(stored?.closure?.how).toBe("answered");
    expect(await bench.store.listEvents({ kinds: ["item-reopened"] })).toEqual(
      [],
    );
    expect(
      (await bench.store.listEvents({ kinds: ["item-closed"] })).map(
        (event) => event.itemId,
      ),
    ).toEqual([answered.id]);
  });
});

describe("given an item this thread closed in an earlier extraction", () => {
  it("then restating it the same day is not a new card, and the prompt says so", async () => {
    const bench = harness([
      modelJson({
        items: [
          { kind: "ask", text: "Which release channel should the CLI use?" },
        ],
      }),
    ]);
    const asked = await bench.store.createItem({
      threadId: TARGET.id,
      kind: "ask",
      text: "Which release channel should the CLI use?",
    });
    await bench.store.closeItem(asked.id, {
      how: "answered",
      evidence: "the reply picks the stable channel",
    });

    const outcome = await extractThreadItems(bench.deps, TARGET, "reply");

    expect(outcome.restated).toBe(1);
    expect(outcome.reopened).toBe(0);
    expect(outcome.created).toBe(0);
    expect((await bench.store.getItem(asked.id))?.status).toBe("closed");
    const prompt = bench.model.requests[0]?.prompt ?? "";
    expect(prompt).toContain("## Recently closed for this thread");
    expect(prompt).toContain(asked.id);
    expect(prompt).toContain("Which release channel should the CLI use?");
  });

  it("then a genuinely different ask from the same reply is still created", async () => {
    const bench = harness([
      modelJson({
        items: [
          { kind: "ask", text: "Which database?" },
          { kind: "ask", text: "Which migration file should run first?" },
        ],
      }),
    ]);
    const restated = await bench.store.createItem({
      threadId: TARGET.id,
      kind: "ask",
      text: "Which database?",
    });
    await bench.store.closeItem(restated.id, {
      how: "handled",
      evidence: "dropped by the user",
    });

    const outcome = await extractThreadItems(bench.deps, TARGET, "reply");

    expect(outcome.restated).toBe(1);
    expect(outcome.created).toBe(1);
    const open = await bench.store.listItems({ threadId: TARGET.id });
    expect(open.map((item) => item.text)).toEqual([
      "Which migration file should run first?",
    ]);
  });

  it("then the same ask after a day is a new card again, because it is new work", async () => {
    const bench = harness([
      modelJson({ items: [{ kind: "ask", text: "Should the CLI be signed?" }] }),
    ]);
    const closed = await bench.store.createItem({
      threadId: TARGET.id,
      kind: "ask",
      text: "Should the CLI be signed?",
    });
    await bench.store.closeItem(closed.id, {
      how: "handled",
      evidence: "settled in the thread",
    });
    bench.advanceDays(2);

    const outcome = await extractThreadItems(bench.deps, TARGET, "reply");

    expect(outcome.restated).toBe(0);
    expect(outcome.created).toBe(1);
  });
});

describe("given a reply that genuinely reopens a closed item", () => {
  it("then it returns with a recorded reopen, never a silent new card", async () => {
    const bench = harness([]);
    const closed = await bench.store.createItem({
      threadId: TARGET.id,
      kind: "ask",
      text: "Which database should the migration use?",
    });
    await bench.store.closeItem(closed.id, {
      how: "handled",
      evidence: "the thread moved on",
    });
    bench.advanceDays(1);
    const model = createFakeModel([
      modelJson({
        items: [
          {
            id: closed.id,
            kind: "ask",
            text: "Which database should the migration use?",
            blocking: true,
          },
        ],
      }),
    ]);

    const outcome = await extractThreadItems(
      { ...bench.deps, model },
      TARGET,
      "We still need that database decision before anything else.",
    );

    expect(outcome.reopened).toBe(1);
    expect(outcome.created).toBe(0);
    const back = await bench.store.getItem(closed.id);
    expect(back?.status).toBe("open");
    expect(back?.blocking).toBe(true);
    const reopens = await bench.store.listEvents({ kinds: ["item-reopened"] });
    expect(reopens).toHaveLength(1);
    expect(reopens[0]).toMatchObject({ itemId: closed.id });
    expect(reopens[0]?.reason).toContain("the reply reopened it");
    expect(
      await bench.store.listEvents({ kinds: ["item-created"] }),
    ).toHaveLength(1);
  });

  it("then an item closed in the same run is not reopened by its own restatement", async () => {
    const bench = harness([]);
    const closed = await bench.store.createItem({
      threadId: TARGET.id,
      kind: "ask",
      text: "Which database should the migration use?",
    });
    const model = createFakeModel([
      modelJson({
        closed: [{ id: closed.id, how: "answered", evidence: "Postgres" }],
        items: [
          {
            id: closed.id,
            kind: "ask",
            text: "Which database should the migration use?",
          },
        ],
      }),
    ]);

    const outcome = await extractThreadItems(
      { ...bench.deps, model },
      TARGET,
      "The shared Postgres.",
    );

    expect(outcome.reopened).toBe(0);
    expect(outcome.restated).toBe(1);
    expect((await bench.store.getItem(closed.id))?.status).toBe("closed");
    expect(await bench.store.listEvents({ kinds: ["item-reopened"] })).toEqual(
      [],
    );
  });
});

describe("given an extraction that creates items", () => {
  it("then the changelog records one creation per item, with its thread and text", async () => {
    const bench = harness([SIX_KINDS_REPLY]);

    await extractThreadItems(bench.deps, TARGET, "reply");

    const created = await bench.store.listEvents({ kinds: ["item-created"] });
    expect(created).toHaveLength(ITEM_KINDS.length);
    const items = await bench.store.listItems({ status: "all" });
    const itemIds = new Set(items.map((item) => item.id));
    for (const event of created) {
      expect(itemIds.has(event.itemId ?? "")).toBe(true);
      expect(event.threadId).toBe(TARGET.id);
      expect(event.reason).toContain(": ");
    }
    expect(created.map((event) => event.reason).sort()).toEqual(
      items
        .map((item) => `${item.kind}: ${item.text}`)
        .sort(),
    );
  });

  it("then a replacement reads as a close and a creation, not a mystery", async () => {
    const bench = harness([]);
    const first = await bench.store.createItem({
      threadId: TARGET.id,
      kind: "your-task",
      text: "Recreate the acquire secret with three keys.",
    });
    await bench.store.closeItem(first.id, {
      how: "handled",
      evidence: "the user recreated it",
    });
    const model = createFakeModel([
      modelJson({
        items: [
          { kind: "your-task", text: "Recreate the music-library secret." },
        ],
      }),
    ]);

    await extractThreadItems({ ...bench.deps, model }, TARGET, "reply");

    const events = await bench.store.listEvents({ threadId: TARGET.id });
    expect(events.map((event) => event.kind)).toEqual([
      "item-created",
      "item-closed",
      "item-created",
    ]);
    expect(new Set(events.map((event) => event.itemId)).size).toBe(2);
  });
});

describe("given a thread archived while its reply was being read", () => {
  it("then the extraction writes nothing for it", async () => {
    const bench = harness([]);
    const model = createFakeModel([
      modelJson({
        items: [{ kind: "ask", text: "Which database?", blocking: true }],
      }),
    ]);

    const outcome = await extractThreadItems(
      { ...bench.deps, model, archived: async () => true },
      TARGET,
      "Which database should this use?",
    );

    expect(outcome.ran).toBe(false);
    expect(outcome.created).toBe(0);
    expect(outcome.newBlockers).toEqual([]);
    expect(await bench.store.listItems({ status: "all" })).toEqual([]);
    expect(bench.warnings.join("\n")).toContain("archived");
  });
});

describe("given a closed picker Ask and a reply that restates its question", () => {
  it("then the picker's item stays closed and the restatement is a new non-picker Ask", async () => {
    const bench = harness([]);
    const picker = await bench.store.createItem({
      threadId: TARGET.id,
      kind: "ask",
      text: "Database",
      picker: { interactionId: "pint_1", questionId: "q0" },
      blocking: true,
    });
    await bench.store.closeItem(picker.id, {
      how: "moot",
      evidence: "the question was dismissed without an answer",
    });
    const model = createFakeModel([
      modelJson({
        items: [{ id: picker.id, kind: "ask", text: "Database" }],
      }),
    ]);

    const outcome = await extractThreadItems(
      { ...bench.deps, model },
      TARGET,
      "Say go and I will shrink the disk.",
    );

    expect(outcome.reopened).toBe(0);
    expect(outcome.created).toBe(1);
    const items = await bench.store.listItems({
      threadId: TARGET.id,
      status: "all",
    });
    expect(items.find((item) => item.id === picker.id)).toMatchObject({
      status: "closed",
      closure: { how: "moot" },
    });
    const restated = items.filter((item) => item.id !== picker.id);
    expect(restated).toHaveLength(1);
    expect(restated[0]).toMatchObject({ status: "open", kind: "ask" });
    expect(restated[0]?.picker).toBeUndefined();
    expect(await bench.store.listEvents({ kinds: ["item-reopened"] })).toEqual(
      [],
    );
    expect(model.requests[0]?.prompt).not.toContain(picker.id);
  });
});
