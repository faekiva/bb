import { describe, expect, it } from "vitest";
import {
  buildStalePrompt,
  parseStaleVerdicts,
} from "../src/sweep/prompts.js";
import {
  closeStaleThreadItems,
  createModelStaleJudge,
  staleCandidates,
} from "../src/sweep/stale.js";
import type { StaleVerdict } from "../src/sweep/prompts.js";
import type { Item } from "../src/store/types.js";
import {
  atDays,
  createFakeFacts,
  createSweepModel,
  MODELS,
  SWEEP_START,
  sweepItem,
  sweepThread,
  workspaceState,
} from "./sweep-fixtures.js";

const THREAD = sweepThread({ id: "thr-1" });
const NOW = new Date(atDays(3));

interface Closures {
  closed: { id: string; how: string; evidence: string | undefined }[];
}

function recordingStore() {
  const closed: Closures["closed"] = [];
  return {
    closed,
    store: {
      async closeItem(
        id: string,
        closure: { how: string; evidence?: string },
      ) {
        closed.push({ id, how: closure.how, evidence: closure.evidence });
        return sweepItem({ id, kind: "ask", text: "closed" });
      },
    },
  };
}

const day = 24 * 60 * 60 * 1000;

function oldItem(input: { id: string; kind: Item["kind"]; text: string }) {
  return sweepItem({
    ...input,
    createdAt: new Date(Date.parse(SWEEP_START) - 2 * day).toISOString(),
  });
}

describe("given an item that has been open more than a day", () => {
  it("then it closes with the evidence that resolved it and the changelog records the source", async () => {
    const { store, closed } = recordingStore();
    const verdict: StaleVerdict = {
      itemId: "item-docs",
      how: "resolved-elsewhere",
      evidence: "The runbook update landed on main.",
      source: "commit abc1234",
    };

    const outcome = await closeStaleThreadItems(
      {
        store,
        facts: createFakeFacts(),
        judge: { verdicts: async () => [verdict] },
        now: () => NOW,
      },
      {
        thread: THREAD,
        items: [
          oldItem({ id: "item-docs", kind: "ask", text: "Update the runbook?" }),
        ],
        descendants: [],
        descendantItems: new Map(),
      },
    );

    expect(outcome).toMatchObject({ considered: 1, closed: 1, kept: 0 });
    expect(closed).toEqual([
      {
        id: "item-docs",
        how: "resolved-elsewhere",
        evidence: "The runbook update landed on main. (commit abc1234)",
      },
    ]);
  });

  it("then an item younger than a day is never even judged", async () => {
    const { store, closed } = recordingStore();
    let judged = 0;

    const outcome = await closeStaleThreadItems(
      {
        store,
        facts: createFakeFacts(),
        judge: {
          verdicts: async () => {
            judged += 1;
            return [];
          },
        },
        now: () => new Date(Date.parse(SWEEP_START) + day / 2),
      },
      {
        thread: THREAD,
        items: [sweepItem({ id: "item-new", kind: "ask", text: "Which db?" })],
        descendants: [],
        descendantItems: new Map(),
      },
    );

    expect(outcome).toEqual({ considered: 0, closed: 0, kept: 0 });
    expect(judged).toBe(0);
    expect(closed).toEqual([]);
  });

  it("then walking away is not a no: an offer stays open on unrelated activity", async () => {
    const { store, closed } = recordingStore();
    const offer = oldItem({
      id: "item-offer",
      kind: "offer",
      text: "I can also tidy the docs.",
    });

    const outcome = await closeStaleThreadItems(
      {
        store,
        facts: createFakeFacts(),
        judge: {
          verdicts: async () => [
            {
              itemId: "item-offer",
              how: "moot",
              evidence: "Thirty days passed and other commits landed.",
              source: "commit def5678",
            },
          ],
        },
        now: () => NOW,
      },
      {
        thread: THREAD,
        items: [offer],
        descendants: [],
        descendantItems: new Map(),
      },
    );

    expect(outcome.closed).toBe(0);
    expect(outcome.kept).toBe(1);
    expect(closed).toEqual([]);
  });

  it("then an offer closes once someone actually did the work", async () => {
    const { store, closed } = recordingStore();

    const outcome = await closeStaleThreadItems(
      {
        store,
        facts: createFakeFacts(),
        judge: {
          verdicts: async () => [
            {
              itemId: "item-offer",
              how: "resolved-elsewhere",
              evidence: "A later thread tidied the docs.",
              source: "thread thr-docs",
            },
          ],
        },
        now: () => NOW,
      },
      {
        thread: THREAD,
        items: [
          oldItem({
            id: "item-offer",
            kind: "offer",
            text: "I can also tidy the docs.",
          }),
        ],
        descendants: [],
        descendantItems: new Map(),
      },
    );

    expect(outcome.closed).toBe(1);
    expect(closed[0]?.how).toBe("resolved-elsewhere");
  });

  it("then Status lines and a premise check in flight are left alone", async () => {
    const { store } = recordingStore();
    const items: Item[] = [
      sweepItem({ id: "item-status", kind: "status", text: "Where it stands." }),
      sweepItem({
        id: "item-verifying",
        kind: "find",
        text: "The health URL is broken.",
        premise: "the health URL is broken",
        verification: "verifying",
        createdAt: new Date(Date.parse(SWEEP_START) - 2 * day).toISOString(),
      }),
    ];

    expect(staleCandidates(items, NOW).map((item) => item.id)).toEqual([]);
    const outcome = await closeStaleThreadItems(
      {
        store,
        facts: createFakeFacts(),
        judge: {
          verdicts: async () => {
            throw new Error("nothing should be judged");
          },
        },
        now: () => NOW,
      },
      {
        thread: THREAD,
        items,
        descendants: [],
        descendantItems: new Map(),
      },
    );
    expect(outcome.considered).toBe(0);
  });
});

describe("given the model that judges stale items", () => {
  it("then it reads the evidence and keeps only verdicts that cite a source", () => {
    expect(
      parseStaleVerdicts(
        JSON.stringify({
          closed: [
            {
              id: "item-a",
              how: "resolved-elsewhere",
              evidence: "landed on main",
              source: "commit abc1234",
            },
            { id: "item-b", how: "moot", evidence: "no source", source: "" },
            { id: "item-c", how: "answered", evidence: "x", source: "y" },
          ],
        }),
      ),
    ).toEqual([
      {
        itemId: "item-a",
        how: "resolved-elsewhere",
        evidence: "landed on main",
        source: "commit abc1234",
      },
    ]);
  });

  it("then prose instead of JSON closes nothing", () => {
    expect(parseStaleVerdicts("I could not decide.")).toEqual([]);
  });

  it("then the prompt carries the thread, the items and what landed", () => {
    const prompt = buildStalePrompt({
      facts: {
        thread: THREAD,
        items: [
          oldItem({ id: "item-docs", kind: "ask", text: "Update the runbook?" }),
        ],
        descendants: [],
        workspace: workspaceState(),
        landed: [
          {
            sha: "abc1234def",
            at: SWEEP_START,
            subject: "docs: rewrite the runbook",
            body: "",
            paths: ["docs/runbook.md"],
          },
        ],
        paths: [{ path: "docs/runbook.md", exists: true }],
        laterThreads: [
          { threadId: "thr-docs", title: "Runbook rewrite", at: SWEEP_START },
        ],
        events: [],
      },
      items: [
        oldItem({ id: "item-docs", kind: "ask", text: "Update the runbook?" }),
      ],
      now: NOW,
    });

    expect(prompt).toContain("Update the runbook?");
    expect(prompt).toContain("docs: rewrite the runbook");
    expect(prompt).toContain("Runbook rewrite");
    expect(prompt).toContain("ageDays");
    expect(prompt).toContain("never counts");
    expect(prompt).toContain("Offers are different");
  });

  it("then a model reply with no usable JSON closes nothing and warns", async () => {
    const model = createSweepModel(["no json here"]);
    const judge = createModelStaleJudge({ model, models: MODELS });
    const { store, closed } = recordingStore();

    const outcome = await closeStaleThreadItems(
      { store, facts: createFakeFacts(), judge, now: () => NOW },
      {
        thread: THREAD,
        items: [oldItem({ id: "item-a", kind: "ask", text: "Which db?" })],
        descendants: [],
        descendantItems: new Map(),
      },
    );

    expect(model.requests).toHaveLength(1);
    expect(model.requests[0]?.model).toBe("neuralwatt/nw-flash-flex");
    expect(outcome.closed).toBe(0);
    expect(closed).toEqual([]);
  });
});

describe("given a thread whose pull request item is old", () => {
  const pullRequest = {
    forge: "github" as const,
    host: "github.com",
    repo: "faekiva/bb",
    number: 21,
    url: "https://github.com/faekiva/bb/pull/21",
    title: "Thread inbox PRs",
    branch: "bb/pr",
    baseBranch: "main",
  };

  function prItem() {
    return oldItem({ id: "item-pr", kind: "pr", text: "PR #21 is open." });
  }

  it("then it is never a stale candidate, however old it is", () => {
    expect(staleCandidates([prItem()], NOW)).toEqual([]);
    expect(
      staleCandidates(
        [prItem(), sweepItem({ id: "item-status", kind: "status", text: "x" })],
        NOW,
      ),
    ).toEqual([]);
  });

  it("then a verdict naming it is refused and the item stays open", async () => {
    const { store, closed } = recordingStore();
    const warnings: string[] = [];

    const outcome = await closeStaleThreadItems(
      {
        store,
        facts: createFakeFacts(),
        judge: {
          verdicts: async () => [
            {
              itemId: "item-pr",
              how: "moot",
              evidence: "That work does not matter any more.",
              source: "commit deadbeef",
            },
          ],
        },
        now: () => NOW,
        log: { warn: (message) => warnings.push(message) },
      },
      {
        thread: THREAD,
        items: [{ ...prItem(), pullRequest }],
        descendants: [],
        descendantItems: new Map(),
      },
    );

    expect(outcome).toMatchObject({ considered: 0, closed: 0 });
    expect(closed).toEqual([]);
    expect(warnings).toEqual([]);
  });

  it("then the brief says a pull request is not the judge's to close", () => {
    const prompt = buildStalePrompt({
      facts: {
        thread: THREAD,
        items: [oldItem({ id: "item-a", kind: "ask", text: "Which db?" })],
        descendants: [],
        workspace: workspaceState(),
        landed: [],
        paths: [],
        laterThreads: [],
        events: [],
      },
      items: [oldItem({ id: "item-a", kind: "ask", text: "Which db?" })],
      now: NOW,
    });
    expect(prompt).toContain("Pull requests are never yours");
  });
});
