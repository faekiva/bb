import { afterEach, describe, expect, it } from "vitest";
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

async function loaded(): Promise<Fixture> {
  const fixture = await load(specs(), markedModel);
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

  it("then the catch-up waits for the install backfill before it reads anything", async () => {
    const fixture = await load(specs(), markedModel);

    const service = fixture.harness.behavior.runService("extraction-catch-up");
    await service.done;

    expect(await fixture.items({ threadId: IDS.unread })).toEqual([]);
    expect(extractionPrompts(fixture)).toEqual([]);
  });
});
