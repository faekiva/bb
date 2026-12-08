import { describe, expect, it } from "vitest";
import {
  buildStalePrompt,
  parseStaleVerdicts,
} from "../src/sweep/prompts.js";
import {
  closeStaleThreadItems,
  createModelStaleJudge,
  staleCandidates,
  staleRefusal,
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

const LANDED = [
  {
    sha: "abc1234deadbeef0001",
    at: SWEEP_START,
    subject: "docs: rewrite the runbook",
    body: "",
    paths: ["docs/runbook.md"],
  },
  {
    sha: "def5678deadbeef0002",
    at: SWEEP_START,
    subject: "chore: unrelated",
    body: "",
    paths: ["docs/index.md"],
  },
];

const LATER_THREADS = [
  { threadId: "thr-docs", title: "Runbook rewrite", at: SWEEP_START },
];

const EVENTS = [
  {
    id: "event-7",
    seq: 7,
    at: SWEEP_START,
    kind: "item-closed" as const,
    threadId: "thr-other",
    itemId: "item-other",
    reason: "the runbook rewrite landed",
  },
];

const INSPECTED_PATHS = [
  { path: "docs/runbook.md", exists: true },
  { path: "docs/gone.md", exists: false },
];

function materialFacts() {
  return createFakeFacts({
    landed: LANDED,
    laterThreads: LATER_THREADS,
    events: EVENTS,
    paths: INSPECTED_PATHS,
  });
}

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
        facts: materialFacts(),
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
        facts: materialFacts(),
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
        facts: materialFacts(),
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
        facts: materialFacts(),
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
        facts: materialFacts(),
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

describe("given a question picker's Ask that is older than a day", () => {
  function pickerItem() {
    return oldItem({
      id: "item-picker",
      kind: "ask",
      text: "Database",
    });
  }

  const withPicker = () => ({
    ...pickerItem(),
    blocking: true,
    picker: { interactionId: "pint_1", questionId: "q0" },
    answers: [
      {
        label: "Shared Postgres (Recommended)",
        text: "Shared Postgres",
        route: "thread" as const,
      },
      { label: "Local SQLite", text: "Local SQLite", route: "thread" as const },
    ],
  });

  it("then it is never a stale candidate, however old it is", () => {
    expect(staleCandidates([withPicker()], NOW)).toEqual([]);
    expect(
      staleCandidates(
        [
          withPicker(),
          sweepItem({ id: "item-status", kind: "status", text: "x" }),
        ],
        NOW,
      ),
    ).toEqual([]);
  });

  it("then the judge is never asked about it", async () => {
    const { store } = recordingStore();
    let asked = 0;

    const outcome = await closeStaleThreadItems(
      {
        store,
        facts: materialFacts(),
        judge: {
          verdicts: async () => {
            asked += 1;
            return [];
          },
        },
        now: () => NOW,
      },
      {
        thread: THREAD,
        items: [withPicker()],
        descendants: [],
        descendantItems: new Map(),
      },
    );

    expect(asked).toBe(0);
    expect(outcome).toMatchObject({ considered: 0, closed: 0 });
  });

  it("then the closure path refuses it even if a widened candidate list offered it", () => {
    expect(staleRefusal(withPicker())).toBe(
      "its live picker decides when it closes",
    );
    expect(
      staleRefusal(oldItem({ id: "item-ask", kind: "ask", text: "Which db?" })),
    ).toBeNull();
    expect(
      staleRefusal({
        ...oldItem({ id: "item-pr", kind: "pr", text: "PR #21." }),
      }),
    ).toBe("its own state decides when it closes");
  });

  it("then a verdict naming it closes nothing and leaves every other candidate alone", async () => {
    const { store, closed } = recordingStore();

    const outcome = await closeStaleThreadItems(
      {
        store,
        facts: materialFacts(),
        judge: {
          verdicts: async () => [
            {
              itemId: "item-picker",
              how: "resolved-elsewhere",
              evidence: "The database choice landed on main.",
              source: "commit abc1234",
            },
          ],
        },
        now: () => NOW,
        log: { warn: () => {} },
      },
      {
        thread: THREAD,
        items: [
          withPicker(),
          oldItem({
            id: "item-docs",
            kind: "find",
            text: "The runbook is gone.",
          }),
        ],
        descendants: [],
        descendantItems: new Map(),
      },
    );

    expect(closed).toEqual([]);
    expect(outcome.closed).toBe(0);
    expect(outcome.considered).toBe(1);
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
        facts: materialFacts(),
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

describe("given a closure that cites material it was not given", () => {
  const ask = oldItem({
    id: "item-ask",
    kind: "ask",
    text: "Should the runbook be rewritten?",
  });

  async function judgeWith(source: string) {
    const { store, closed } = recordingStore();
    const warnings: string[] = [];
    const outcome = await closeStaleThreadItems(
      {
        store,
        facts: materialFacts(),
        judge: {
          verdicts: async () => [
            {
              itemId: "item-ask",
              how: "moot",
              evidence: "That no longer matters.",
              source,
            },
          ],
        },
        now: () => NOW,
        log: { warn: (message) => warnings.push(message) },
      },
      {
        thread: THREAD,
        items: [ask],
        descendants: [],
        descendantItems: new Map(),
      },
    );
    return { outcome, closed, warnings };
  }

  it("then a fabricated commit closes nothing and is logged", async () => {
    const { outcome, closed, warnings } = await judgeWith("commit deadbeef");

    expect(outcome).toMatchObject({ considered: 1, closed: 0, kept: 1 });
    expect(closed).toEqual([]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("commit deadbeef");
    expect(warnings[0]).toContain("not evidence gathered for it");
  });

  it("then an unknown thread, event or path closes nothing either", async () => {
    for (const source of [
      "thread thr-somewhere-else",
      "event 999",
      "checkout docs/never-inspected.md",
      "checkout src/unrelated.ts",
    ]) {
      const { outcome, closed } = await judgeWith(source);
      expect(outcome.closed, source).toBe(0);
      expect(closed, source).toEqual([]);
    }
  });

  it("then a source in no recognised form closes nothing", async () => {
    for (const source of [
      "I am fairly sure it is done",
      "pr 21",
      "commit",
      "commit not-a-sha",
    ]) {
      const { outcome, closed } = await judgeWith(source);
      expect(outcome.closed, source).toBe(0);
      expect(closed, source).toEqual([]);
    }
  });

  it("then each supported kind of citation closes it when the material holds it", async () => {
    const sources = [
      "commit abc1234deadbeef0001",
      "commit abc1234",
      "thread thr-docs",
      "event 7",
      "checkout docs/runbook.md",
      "checkout docs/gone.md",
    ];
    for (const source of sources) {
      const { outcome, closed } = await judgeWith(source);
      expect(outcome.closed, source).toBe(1);
      expect(closed[0], source).toMatchObject({ id: "item-ask", how: "moot" });
      expect(closed[0]?.evidence, source).toContain(source);
    }
  });

  it("then a commit cited from another thread's history still has to be in the material", async () => {
    const { outcome, closed } = await judgeWith("commit 0000000abcdef");

    expect(outcome.closed).toBe(0);
    expect(closed).toEqual([]);
  });
});
