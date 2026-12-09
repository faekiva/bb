import { afterEach, describe, expect, it } from "vitest";
import { BACKFILL_MARKER, writeSweepState } from "../src/store/kv.js";
import type { HeldThread } from "../src/ui/types.js";
import {
  disposeHosts,
  heldReply,
  load,
  type Fixture,
  type Spec,
} from "./sweep-harness.js";

const IDS = {
  unread: "thr-unread",
  empty: "thr-empty",
  read: "thr-read",
} as const;

const EXTRACTION_MARKER = "## The thread's final reply";
const HELD_MARKER = "## Threads the daily check would not archive";

function specs(): Spec[] {
  return [
    {
      id: IDS.unread,
      title: "Retry the upload",
      reply: "I left the retry fix in the worktree, and pushed nothing.",
    },
    { id: IDS.empty, title: "Nothing said", reply: "" },
    {
      id: IDS.read,
      title: "Already read",
      reply: "Done, the migration finished.",
    },
  ];
}

function markedModel(prompt: string): string {
  if (prompt.includes(EXTRACTION_MARKER)) {
    const threadId = /id: (thr-[a-z]+)/u.exec(prompt)?.[1] ?? "unknown";
    return JSON.stringify({
      items: [{ kind: "status", text: `Where ${threadId} stands.` }],
      closed: [],
    });
  }
  if (prompt.includes(HELD_MARKER)) return heldReply([]);
  return JSON.stringify({ closed: [] });
}

function extractionPrompts(fixture: Fixture): string[] {
  return fixture.prompts.filter((prompt) => prompt.includes(EXTRACTION_MARKER));
}

async function markBackfilled(fixture: Fixture): Promise<Fixture> {
  await fixture.bb.storage.kv.set(BACKFILL_MARKER, true);
  return fixture;
}

async function loaded(): Promise<Fixture> {
  const fixture = await markBackfilled(await load(specs(), markedModel));
  await fixture.store.createItem({
    threadId: IDS.read,
    kind: "status",
    text: "Where thr-read stands.",
  });
  return fixture;
}

afterEach(async () => {
  await disposeHosts();
});

describe("given held cards left over from an older release", () => {
  const OLD_DETAIL =
    "Its items were never read from a reply, so nothing here says it is finished.";
  const OLD_REASON = `${OLD_DETAIL} Nothing here says it is finished.`;

  async function withHeld(held: readonly HeldThread[]): Promise<Fixture> {
    const fixture = await markBackfilled(await load(specs(), markedModel));
    await writeSweepState(fixture.bb, {
      ranAt: held[0]?.at ?? "2026-12-08T10:17:00.991Z",
      held: [...held],
      resurfacing: [],
      resurfacedOn: {},
    });
    return fixture;
  }

  it("then the startup refresh rewrites a stale hold in today's words", async () => {
    const fixture = await withHeld([
      {
        threadId: IDS.empty,
        title: "Nothing said",
        code: "not-extracted",
        detail: OLD_DETAIL,
        reason: OLD_REASON,
        at: "2026-12-08T10:17:00.991Z",
      },
    ]);

    const service = fixture.harness.behavior.runService("extraction-catch-up");
    await service.done;

    const held = (await fixture.sweepState()).held;
    expect(held).toHaveLength(1);
    expect(held[0]?.code).toBe("empty-last-reply");
    expect(held[0]?.detail).toBe(
      "No reply could be read from it, so nothing says it is finished.",
    );
    expect(held[0]?.reason).toBe(held[0]?.detail);
    expect(held[0]?.reason).not.toContain("Its items were never read");
  });

  it("then a hold that still says the same thing keeps its written reason", async () => {
    const detail =
      "No reply could be read from it, so nothing says it is finished.";
    const fixture = await withHeld([
      {
        threadId: IDS.empty,
        title: "Nothing said",
        code: "empty-last-reply",
        detail,
        reason: "The last turn ended without a reply, so the work state is unknown.",
        at: "2026-12-08T10:17:00.991Z",
      },
    ]);

    const service = fixture.harness.behavior.runService("extraction-catch-up");
    await service.done;

    const held = (await fixture.sweepState()).held;
    const entry = held.find((candidate) => candidate.threadId === IDS.empty);
    expect(entry?.reason).toBe(
      "The last turn ended without a reply, so the work state is unknown.",
    );
    expect(entry?.at).toBe("2026-12-08T10:17:00.991Z");
  });
});

describe("given an open thread nobody ever read", () => {
  it("then the catch-up extracts it and its not-extracted hold goes away", async () => {
    const fixture = await loaded();
    await fixture.runSweep();

    expect(
      (await fixture.sweepState()).held.map((entry) => entry.threadId),
    ).toContain(IDS.unread);

    await fixture.harness.behavior.runSchedule("extraction-catch-up");

    expect(
      (await fixture.items({ threadId: IDS.unread })).map((item) => item.text),
    ).toEqual(["Where thr-unread stands."]);
    expect(
      (await fixture.sweepState()).held.map((entry) => entry.threadId),
    ).not.toContain(IDS.unread);
    expect(extractionPrompts(fixture)).toHaveLength(1);
    expect(fixture.archived).not.toContain(IDS.unread);
  });

  it("then a second run leaves it alone without asking the model again", async () => {
    const fixture = await loaded();
    await fixture.runSweep();
    await fixture.harness.behavior.runSchedule("extraction-catch-up");
    await fixture.harness.behavior.runSchedule("extraction-catch-up");

    expect(extractionPrompts(fixture)).toHaveLength(1);
    expect(
      (await fixture.store.listItems({ status: "all" })).filter(
        (item) => item.threadId === IDS.unread,
      ),
    ).toHaveLength(1);
  });

  it("then a thread that can't be read holds on one honest line", async () => {
    const fixture = await loaded();
    await fixture.runSweep();

    const empty = (await fixture.sweepState()).held.find(
      (entry) => entry.threadId === IDS.empty,
    );
    if (empty === undefined) throw new Error("the empty thread must be held");

    expect(empty.code).toBe("empty-last-reply");
    expect(empty.reason).toBe(empty.detail);
    expect(empty.reason).toContain("No reply could be read from it");
    expect(extractionPrompts(fixture)).toEqual([]);
  });

  it("then the startup service waits for the install backfill before it reads anything", async () => {
    const fixture = await load(specs(), markedModel);

    const service = fixture.harness.behavior.runService("extraction-catch-up");
    await service.done;

    expect(await fixture.items({ threadId: IDS.unread })).toEqual([]);
    expect(extractionPrompts(fixture)).toEqual([]);
  });

  it("then the twenty-minute schedule waits for the backfill too", async () => {
    const fixture = await load(specs(), markedModel);

    await fixture.harness.behavior.runSchedule("extraction-catch-up");

    expect(await fixture.items({ threadId: IDS.unread })).toEqual([]);
    expect(extractionPrompts(fixture)).toEqual([]);
  });
});

describe("given a thread whose only history is a closed picker Ask", () => {
  it("then the catch-up still reads it and the hold goes away", async () => {
    const fixture = await markBackfilled(await load(specs(), markedModel));
    const picked = await fixture.store.createItem({
      threadId: IDS.unread,
      kind: "ask",
      text: "Which CI runner do you want?",
      picker: { interactionId: "interaction-1", questionId: "question-1" },
    });
    await fixture.store.closeItem(picked.id, { how: "answered" });
    await fixture.runSweep();

    const before = (await fixture.sweepState()).held.find(
      (entry) => entry.threadId === IDS.unread,
    );
    expect(before?.code).toBe("not-extracted");

    await fixture.harness.behavior.runSchedule("extraction-catch-up");

    expect(
      (await fixture.items({ threadId: IDS.unread }))
        .map((item) => `${item.kind}:${item.status}`)
        .sort(),
    ).toEqual(["ask:closed", "status:open"]);
    expect(
      (await fixture.sweepState()).held.map((entry) => entry.threadId),
    ).not.toContain(IDS.unread);
  });
});
