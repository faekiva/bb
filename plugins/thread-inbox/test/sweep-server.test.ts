import { makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  disposeHosts,
  heldReply,
  load,
  type Fixture,
  type Spec,
  staleReply,
  statusItem,
} from "./sweep-harness.js";

const START = "2026-12-07T09:00:00.000Z";
const DAY = 24 * 60 * 60 * 1000;

function at(daysFromStart: number): string {
  return new Date(Date.parse(START) + daysFromStart * DAY).toISOString();
}

const IDS = {
  safe: "thr-safe",
  running: "thr-running",
  offer: "thr-offer",
  pullRequest: "thr-pr",
  unpushed: "thr-unpushed",
  parent: "thr-parent",
  child: "thr-child",
  pending: "thr-pending",
  failed: "thr-failed",
  empty: "thr-empty",
} as const;

function entryFifteenSpecs(): Spec[] {
  return [
    {
      id: IDS.safe,
      title: "Migration finished",
      environmentId: "env-safe",
      workspace: { path: "/repo/safe", branch: "bb/safe" },
    },
    { id: IDS.running, title: "Still running", status: "active" },
    { id: IDS.offer, title: "Docs offer" },
    { id: IDS.pullRequest, title: "PR open" },
    {
      id: IDS.unpushed,
      title: "Unpushed work",
      environmentId: "env-unpushed",
      workspace: {
        path: "/repo/unpushed",
        branch: "bb/unpushed",
        state: {
          unpushed: [
            {
              sha: "abc1234def",
              at: START,
              subject: "fix: keep the retry",
              body: "",
              paths: ["src/retry.ts"],
            },
          ],
        },
      },
    },
    { id: IDS.parent, title: "Parent of open work" },
    { id: IDS.child, title: "Child still open", parentThreadId: IDS.parent },
    { id: IDS.pending, title: "Waiting on an answer in bb", interactions: 1 },
    { id: IDS.failed, title: "Last turn failed", status: "error" },
    { id: IDS.empty, title: "Nothing said", reply: "" },
  ];
}

function entryFifteenModel(prompt: string): string {
  if (prompt.includes("## Threads the daily check would not archive")) {
    return heldReply([
      {
        id: IDS.unpushed,
        reason:
          "The retry fix is committed only on this machine and exists nowhere else.",
      },
      {
        id: IDS.parent,
        reason: "Its child thread still holds an unanswered offer.",
      },
      {
        id: IDS.pending,
        reason: "It is waiting on an answer from you in bb.",
      },
      {
        id: IDS.empty,
        reason: "It never said anything, so nothing shows it finished.",
      },
    ]);
  }
  return staleReply([]);
}

async function seedEntryFifteen(fixture: Fixture): Promise<void> {
  for (const id of Object.values(IDS)) await statusItem(fixture, id);
  const offers = [
    { threadId: IDS.offer, text: "I can also tidy the deployment docs." },
    { threadId: IDS.child, text: "I can add the metrics dashboard." },
  ];
  for (const offer of offers) {
    await fixture.store.createItem({
      threadId: offer.threadId,
      kind: "offer",
      text: offer.text,
    });
  }
  await fixture.store.createItem({
    threadId: IDS.pullRequest,
    kind: "pr",
    text: "PR #21 is open and waiting on review.",
    pullRequest: {
      forge: "github",
      host: "github.com",
      repo: "faekiva/bb",
      number: 21,
      url: "https://github.com/faekiva/bb/pull/21",
      title: "Thread inbox PRs",
      branch: "bb/pr",
      baseBranch: "main",
    },
  });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(START));
});

afterEach(async () => {
  vi.useRealTimers();
  await disposeHosts();
});

describe("given the daily check and threads that are and are not finished", () => {
  it("then only the provably finished thread is archived and each other names what it failed", async () => {
    const fixture = await load(entryFifteenSpecs(), entryFifteenModel);
    await seedEntryFifteen(fixture);

    await fixture.runSweep();

    expect(fixture.archived).toEqual([IDS.safe]);

    const state = await fixture.sweepState();
    expect(typeof state.ranAt).toBe("string");
    expect(
      Object.fromEntries(state.held.map((held) => [held.threadId, held.code])),
    ).toEqual({
      [IDS.running]: "running",
      [IDS.offer]: "open-items",
      [IDS.pullRequest]: "open-pull-request",
      [IDS.unpushed]: "unpushed-commits",
      [IDS.child]: "open-items",
      [IDS.parent]: "open-descendants",
      [IDS.pending]: "pending-interaction",
      [IDS.failed]: "running",
      [IDS.empty]: "empty-last-reply",
    });
    expect(state.held.map((held) => held.threadId)).not.toContain(IDS.safe);
  });

  it("then each held thread says in plain terms what would be lost", async () => {
    const fixture = await load(entryFifteenSpecs(), entryFifteenModel);
    await seedEntryFifteen(fixture);

    await fixture.runSweep();

    const state = await fixture.sweepState();
    const unpushed = state.held.find((held) => held.threadId === IDS.unpushed);
    expect(unpushed?.reason).toBe(
      "The retry fix is committed only on this machine and exists nowhere else.",
    );
    const parent = state.held.find((held) => held.threadId === IDS.parent);
    expect(parent?.reason).toContain("child thread still holds an unanswered offer");
    const offer = state.held.find((held) => held.threadId === IDS.offer);
    expect(offer?.reason).toContain("I can also tidy the deployment docs.");
    for (const held of state.held) {
      expect(held.reason).not.toMatch(/\b\d+ (files|commits|paths)\b/u);
    }
    const heldPrompt = fixture.prompts.find((prompt) =>
      prompt.includes("## Threads the daily check would not archive"),
    );
    expect(heldPrompt).toContain("fix: keep the retry");
    expect(heldPrompt).toContain("I can add the metrics dashboard.");
  });

  it("then a Status line never stops a finished thread from archiving", async () => {
    const fixture = await load(entryFifteenSpecs(), entryFifteenModel);
    await seedEntryFifteen(fixture);

    const before = await fixture.items({ threadId: IDS.safe, status: "open" });
    expect(before.map((item) => item.kind)).toEqual(["status"]);

    await fixture.runSweep();

    expect(fixture.archived).toEqual([IDS.safe]);
  });

  it("then the archive closes what the thread was waiting on and the changelog offers Unarchive", async () => {
    const fixture = await load(entryFifteenSpecs(), entryFifteenModel);
    await seedEntryFifteen(fixture);
    await fixture.runSweep();

    await fixture.emitArchived(IDS.safe);

    const items = await fixture.items({ threadId: IDS.safe });
    expect(items.map((item) => item.closure?.how)).toEqual(["archived"]);
    const events = await fixture.events();
    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "thread-archived",
          threadId: IDS.safe,
        }),
      ]),
    );

    await fixture.emitUnarchived(IDS.safe);
    const reopened = await fixture.items({
      threadId: IDS.safe,
      status: "open",
    });
    expect(reopened.map((item) => item.kind)).toEqual(["status"]);
  });

  it("then the check acts on nothing else: no message, fork, task or issue", async () => {
    const fixture = await load(entryFifteenSpecs(), entryFifteenModel);
    await seedEntryFifteen(fixture);

    await fixture.runSweep();

    expect(fixture.sent).toEqual([]);
    expect(fixture.forks()).toBe(0);
    for (const prompt of fixture.prompts) {
      expect(
        prompt.includes("## Threads the daily check would not archive") ||
          prompt.includes("## Items that have been open more than a day"),
      ).toBe(true);
    }
    expect(fixture.hostMethods()).not.toContain("createPlanTask");
    expect(fixture.hostMethods()).not.toContain("createStoreTask");
    expect(fixture.hostMethods()).not.toContain("createIssue");
    const events = await fixture.events();
    expect(
      events.filter((event) =>
        ["answer-sent", "child-started", "find-filed"].includes(event.kind),
      ),
    ).toEqual([]);
  });
});

describe("given an item that has been open more than a day", () => {
  it("then the check closes it with the evidence that resolved it", async () => {
    const specs: Spec[] = [
      {
        id: "thr-stale",
        title: "Update the runbook",
        environmentId: "env-stale",
        workspace: { path: "/repo/stale", branch: "bb/stale" },
      },
      { id: "thr-walking", title: "A walked-away offer" },
    ];
    let staleId = "";
    let offerId = "";
    const fixture = await load(specs, (prompt) => {
      if (prompt.includes("## Items that have been open more than a day")) {
        return staleReply([
          {
            id: staleId,
            how: "resolved-elsewhere",
            evidence: "The runbook rewrite landed on main.",
            source: "commit abc1234",
          },
          {
            id: offerId,
            how: "moot",
            evidence: "Thirty days passed and unrelated commits landed.",
            source: "commit def5678",
          },
        ]);
      }
      if (prompt.includes("## Threads the daily check would not archive")) {
        return heldReply([
          {
            id: "thr-walking",
            reason: "It offered to tidy the docs and nobody did it.",
          },
        ]);
      }
      return "{}";
    });

    vi.setSystemTime(new Date(at(-2)));
    await statusItem(fixture, "thr-stale");
    await statusItem(fixture, "thr-walking");
    staleId = (
      await fixture.store.createItem({
        threadId: "thr-stale",
        kind: "ask",
        text: "Should the runbook be rewritten?",
      })
    ).id;
    offerId = (
      await fixture.store.createItem({
        threadId: "thr-walking",
        kind: "offer",
        text: "I can also tidy the docs.",
      })
    ).id;
    vi.setSystemTime(new Date(START));

    await fixture.runSweep();

    const closed = await fixture.items({ threadId: "thr-stale", status: "closed" });
    expect(closed).toHaveLength(1);
    expect(closed[0]?.id).toBe(staleId);
    expect(closed[0]?.closure).toMatchObject({
      how: "resolved-elsewhere",
    });
    expect(closed[0]?.closure?.evidence).toContain(
      "The runbook rewrite landed on main.",
    );
    expect(closed[0]?.closure?.evidence).toContain("commit abc1234");

    const events = await fixture.events();
    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "item-closed",
          threadId: "thr-stale",
          itemId: staleId,
          reason: expect.stringContaining("commit abc1234"),
        }),
      ]),
    );

    const stillOpen = await fixture.items({
      threadId: "thr-walking",
      status: "open",
    });
    expect(stillOpen.map((item) => item.id)).toContain(offerId);
    expect(closed.map((item) => item.id)).not.toContain(offerId);
  });
});

describe("given threads that moved while the check was deciding", () => {
  it("then a thread the user resumed is not archived on the stale snapshot", async () => {
    const specs: Spec[] = [
      { id: "thr-resumed", title: "Resumed a moment ago" },
      { id: "thr-asked", title: "Asked a question a moment ago" },
    ];
    const fixture = await load(specs, (prompt) =>
      prompt.includes("## Threads the daily check would not archive")
        ? heldReply([
            { id: "thr-resumed", reason: "It is running again." },
            { id: "thr-asked", reason: "It is waiting on an answer in bb." },
          ])
        : "{}",
    );
    await statusItem(fixture, "thr-resumed");
    await statusItem(fixture, "thr-asked");
    fixture.setLiveStatus("thr-resumed", "active");
    const asked = specs.find((spec) => spec.id === "thr-asked");
    if (asked !== undefined) asked.liveInteractions = 1;

    await fixture.runSweep();

    expect(fixture.archived).toEqual([]);
    const state = await fixture.sweepState();
    expect(
      Object.fromEntries(state.held.map((held) => [held.threadId, held.code])),
    ).toEqual({
      "thr-resumed": "running",
      "thr-asked": "pending-interaction",
    });
  });
});

describe("given a parent whose child is not finished", () => {
  it("then the daily check leaves both open", async () => {
    const specs: Spec[] = [
      { id: "thr-parent", title: "Parent" },
      { id: "thr-child", title: "Child", parentThreadId: "thr-parent" },
    ];
    const fixture = await load(specs, (prompt) =>
      prompt.includes("## Threads the daily check would not archive")
        ? heldReply([
            {
              id: "thr-child",
              reason: "It still holds an offer nobody answered.",
            },
            {
              id: "thr-parent",
              reason: "Its child thread still holds that offer.",
            },
          ])
        : "{}",
    );
    await statusItem(fixture, "thr-parent");
    await statusItem(fixture, "thr-child");
    await fixture.store.createItem({
      threadId: "thr-child",
      kind: "offer",
      text: "I can add the metrics dashboard.",
    });

    await fixture.runSweep();

    expect(fixture.archived).toEqual([]);
    const codes = Object.fromEntries(
      (await fixture.sweepState()).held.map((held) => [
        held.threadId,
        held.code,
      ]),
    );
    expect(codes["thr-child"]).toBe("open-items");
    expect(codes["thr-parent"]).toBe("open-descendants");
  });

  it("then a manual Archive takes the whole subtree deepest first", async () => {
    const specs: Spec[] = [
      { id: "thr-parent", title: "Parent" },
      { id: "thr-child", title: "Child", parentThreadId: "thr-parent" },
      { id: "thr-grandchild", title: "Grandchild", parentThreadId: "thr-child" },
    ];
    const fixture = await load(specs, () => "{}");
    await statusItem(fixture, "thr-parent");
    await statusItem(fixture, "thr-child");
    await statusItem(fixture, "thr-grandchild");

    const result = await fixture.rpc<{ archivedThreadIds: string[] }>(
      "thread_press",
      { threadId: "thr-parent", action: "archive" },
    );

    expect(result.archivedThreadIds).toEqual([
      "thr-grandchild",
      "thr-child",
      "thr-parent",
    ]);
    expect(fixture.archived).toEqual([
      "thr-grandchild",
      "thr-child",
      "thr-parent",
    ]);

    for (const threadId of result.archivedThreadIds) {
      await fixture.emitArchived(threadId);
    }
    for (const threadId of result.archivedThreadIds) {
      const items = await fixture.items({ threadId });
      expect(items.every((item) => item.closure?.how === "archived")).toBe(true);
    }
    const events = await fixture.events();
    expect(
      events.filter((event) => event.kind === "thread-archived"),
    ).toHaveLength(3);
  });
});

describe("given a shelved thread and the day of the week", () => {
  const specs: Spec[] = [
    { id: "thr-shelved", title: "Parked work" },
    { id: "thr-live", title: "Live work", reply: "" },
  ];

  async function withShelved(fixture: Fixture): Promise<void> {
    await statusItem(fixture, "thr-shelved");
    await statusItem(fixture, "thr-live");
    vi.setSystemTime(new Date(at(-3)));
    await fixture.store.createItem({
      threadId: "thr-shelved",
      kind: "ask",
      text: "Should this keep going?",
    });
    vi.setSystemTime(new Date(START));
    await fixture.store.appendEvent({
      kind: "thread-shelved",
      threadId: "thr-shelved",
      reason: "shelved for later",
    });
  }

  it("then nothing re-checks it, not even an idle, and it is not archived while shelved", async () => {
    const fixture = await load(specs, (prompt) =>
      prompt.includes("## Items that have been open more than a day")
        ? staleReply([])
        : heldReply([]),
    );
    await withShelved(fixture);

    await fixture.runSweep();
    const promptsAfterSweep = fixture.prompts.length;
    await fixture.harness.behavior.emitThreadEvent("thread.idle", {
      thread: makeThreadResponse({
        id: "thr-shelved",
        title: "Parked work",
        status: "idle",
      }),
      lastAssistantText: "I also found another thing to fix.",
    });

    expect(fixture.archived).toEqual([]);
    expect((await fixture.sweepState()).resurfacing).toEqual([]);
    expect(
      fixture.prompts.some((prompt) => prompt.includes("thr-shelved")),
    ).toBe(false);
    expect(fixture.prompts.length).toBe(promptsAfterSweep);
    const items = await fixture.items({ threadId: "thr-shelved", status: "open" });
    expect(items).toHaveLength(2);
  });

  it("then Tuesday brings it back as still want this? with three presses", async () => {
    const tuesday = new Date("2026-12-08T09:00:00.000Z");
    const fixture = await load(specs, (prompt) =>
      prompt.includes("## Items that have been open more than a day")
        ? staleReply([])
        : heldReply([]),
    );
    await withShelved(fixture);

    vi.setSystemTime(tuesday);
    await fixture.runSweep();
    vi.setSystemTime(new Date(Date.parse(tuesday.toISOString()) + 60_000));
    await fixture.runSweep();

    const state = await fixture.sweepState();
    expect(state.resurfacing.map((entry) => entry.threadId)).toEqual([
      "thr-shelved",
    ]);
    expect(state.resurfacing[0]?.ask.text).toBe("still want this?");
    expect(state.resurfacing[0]?.ask.actions.map((action) => action.label)).toEqual(
      ["Keep shelved", "Unshelve", "Archive"],
    );
  });

  it("then Keep shelved drops the question, Unshelve brings it back to the Inbox", async () => {
    const tuesday = new Date("2026-12-08T09:00:00.000Z");
    const fixture = await load(specs, (prompt) =>
      prompt.includes("## Items that have been open more than a day")
        ? staleReply([])
        : heldReply([]),
    );
    await withShelved(fixture);
    vi.setSystemTime(tuesday);
    await fixture.runSweep();

    await fixture.rpc("thread_press", {
      threadId: "thr-shelved",
      action: "keep-shelved",
    });
    expect((await fixture.sweepState()).resurfacing).toEqual([]);

    const signals = fixture.harness.realtimeSignals;
    const before = signals.length;
    await fixture.rpc("thread_press", {
      threadId: "thr-shelved",
      action: "unshelve",
    });
    const threads = (
      (await fixture.rpc("threads_list", {})) as {
        threads: { id: string; shelved: boolean }[];
      }
    ).threads;
    expect(threads.find((thread) => thread.id === "thr-shelved")?.shelved).toBe(
      false,
    );
    expect(
      signals.slice(before).some((signal) => signal.channel === "thread-inbox"),
    ).toBe(true);

    const events = await fixture.events();
    expect(events.map((event) => event.kind)).toEqual(
      expect.arrayContaining(["thread-shelved", "thread-unshelved"]),
    );
  });

  it("then Archive from the Tuesday question archives it and closes its items", async () => {
    const tuesday = new Date("2026-12-08T09:00:00.000Z");
    const fixture = await load(specs, (prompt) =>
      prompt.includes("## Items that have been open more than a day")
        ? staleReply([])
        : heldReply([]),
    );
    await withShelved(fixture);
    vi.setSystemTime(tuesday);
    await fixture.runSweep();

    await fixture.rpc("thread_press", {
      threadId: "thr-shelved",
      action: "archive",
    });
    expect(fixture.archived).toEqual(["thr-shelved"]);
    await fixture.emitArchived("thr-shelved");

    const items = await fixture.items({ threadId: "thr-shelved" });
    expect(items.every((item) => item.closure?.how === "archived")).toBe(true);
    expect((await fixture.sweepState()).resurfacing).toEqual([]);
  });
});

describe("given a thread holding an offer it could take alone", () => {
  it("then Nudge is a press that sends exactly one message", async () => {
    const specs: Spec[] = [{ id: "thr-offer", title: "Docs offer" }];
    const fixture = await load(specs, (prompt) =>
      prompt.includes("## Threads the daily check would not archive")
        ? heldReply([
            {
              id: "thr-offer",
              reason: "It offered to tidy the docs and nobody answered.",
            },
          ])
        : "{}",
    );
    await statusItem(fixture, "thr-offer");
    await fixture.store.createItem({
      threadId: "thr-offer",
      kind: "offer",
      text: "I can also tidy the deployment docs.",
    });

    await fixture.runSweep();
    expect(fixture.sent).toEqual([]);

    const state = await fixture.sweepState();
    expect(state.held.map((held) => held.threadId)).toEqual(["thr-offer"]);

    await fixture.rpc("thread_press", { threadId: "thr-offer", action: "nudge" });

    expect(fixture.sent).toHaveLength(1);
    expect(fixture.sent[0]?.text).toContain("deployment docs");
    const events = await fixture.events();
    expect(events.map((event) => event.kind)).toEqual(
      expect.arrayContaining(["thread-nudged"]),
    );
  });
});

describe("given a press the server cannot honour", () => {
  it("then a press for an unknown thread is refused, not silently ignored", async () => {
    const fixture = await load([{ id: "thr-1", title: "One" }], () => "{}");

    await expect(
      fixture.rpc("thread_press", {
        threadId: "thr-missing",
        action: "archive",
      }),
    ).rejects.toThrow(/there is no thread/u);
  });
});
