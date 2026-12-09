import { createFakeSdk } from "@get-bb/plugin-sdk/testing";
import { describe, expect, it } from "vitest";
import type { ExtractionDeps } from "../src/extraction/extract.js";
import { createFocusRegistry } from "../src/focus.js";
import {
  createBackfill,
  createExtractionCatchUp,
  failureBackoffMs,
  type AttemptLog,
  type BackfillThread,
  type ExtractionAttempt,
  type ThreadSource,
} from "../src/lifecycle/backfill.js";
import { createThreadQueue } from "../src/lifecycle/queue.js";
import type { ModelClient } from "../src/model/client.js";
import { createSdkThreadSource } from "../src/threads.js";
import { createTestStore, modelJson } from "./fixtures.js";

const THREADS: BackfillThread[] = [
  { id: "thr-1", projectId: "proj-1", title: "Ship the inbox" },
  { id: "thr-2", projectId: "proj-1", title: "Fix the loader" },
  { id: "thr-3", projectId: "proj-1", title: "Nothing said yet" },
];

function setup(model: ModelClient) {
  const bench = createTestStore();
  const verification = { starts: 0, start() { this.starts += 1; } };
  const extraction: ExtractionDeps = {
    store: bench.store,
    model,
    focus: createFocusRegistry(),
    models: async () => ({ focused: "test/focused", unfocused: "test/unfocused" }),
    now: bench.now,
  };
  return { ...bench, extraction, verification };
}

const threadOfPrompt = (prompt: string): string =>
  /id: (thr-\d+)/u.exec(prompt)?.[1] ?? "unknown";

describe("given open threads that predate the plugin", () => {
  it("then every open thread's latest reply is extracted once", async () => {
    const model: ModelClient & { prompts: string[] } = {
      prompts: [],
      async complete({ prompt }) {
        this.prompts.push(prompt);
        const threadId = threadOfPrompt(prompt);
        return modelJson({
          items: [{ kind: "status", text: `Where ${threadId} stands.` }],
        });
      },
    };
    const bench = setup(model);
    const source: ThreadSource = {
      async listOpenThreads() {
        return THREADS;
      },
      async latestReply(threadId) {
        return threadId === "thr-3" ? null : `final reply for ${threadId}`;
      },
    };
    const backfill = createBackfill({
      source,
      extraction: bench.extraction,
      verification: bench.verification,
      log: { warn() {}, info() {} },
    });

    const report = await backfill();

    expect(report).toEqual({
      threads: 3,
      extracted: 2,
      created: 2,
      closed: 0,
      questions: 0,
      skipped: 1,
      failed: 0,
    });
    const items = await bench.store.listItems({ status: "all" });
    expect(
      items.map((item) => [item.threadId, item.text]).sort(),
    ).toEqual([
      ["thr-1", "Where thr-1 stands."],
      ["thr-2", "Where thr-2 stands."],
    ]);
    expect(model.prompts).toHaveLength(2);
    expect(model.prompts.join("\n")).toContain("final reply for thr-1");
    expect(bench.verification.starts).toBe(1);
  });

  it("then one thread's failure does not stop the rest", async () => {
    const model: ModelClient = {
      async complete({ prompt }) {
        if (threadOfPrompt(prompt) === "thr-1") throw new Error("provider down");
        return modelJson({ items: [{ kind: "status", text: "fine" }] });
      },
    };
    const bench = setup(model);
    const warnings: string[] = [];
    const backfill = createBackfill({
      source: {
        async listOpenThreads() {
          return THREADS.slice(0, 2);
        },
        async latestReply(threadId) {
          return `reply for ${threadId}`;
        },
      },
      extraction: bench.extraction,
      log: {
        warn(message) {
          warnings.push(message);
        },
      },
    });

    const report = await backfill();

    expect(report).toMatchObject({ threads: 2, extracted: 1, failed: 1 });
    expect(warnings.join("\n")).toContain("backfill for thr-1 failed");
    expect(
      (await bench.store.listItems({ status: "all" })).map((item) => item.threadId),
    ).toEqual(["thr-2"]);
  });
});

describe("given open threads nobody ever read", () => {
  function attemptsLog(
    start: Record<string, ExtractionAttempt> = {},
  ): AttemptLog & { written: Record<string, ExtractionAttempt>[] } {
    let current = { ...start };
    const written: Record<string, ExtractionAttempt>[] = [];
    return {
      written,
      async read() {
        return current;
      },
      async write(next) {
        current = { ...next };
        written.push({ ...next });
      },
    };
  }

  function catchUp(
    model: ModelClient,
    replies: ReadonlyMap<string, string>,
    overrides: {
      limit?: number;
      shelved?: ReadonlySet<string>;
      attempts?: ReturnType<typeof attemptsLog>;
      warnings?: string[];
      now?: () => Date;
    } = {},
  ) {
    const bench = setup(model);
    const attempts = overrides.attempts ?? attemptsLog();
    const run = createExtractionCatchUp({
      source: {
        async listOpenThreads() {
          return THREADS;
        },
        async latestReply(threadId) {
          const reply = replies.get(threadId);
          return reply === undefined ? null : reply;
        },
      },
      store: bench.store,
      extraction: bench.extraction,
      attempts,
      shelved: async () => overrides.shelved ?? new Set<string>(),
      log: {
        warn(message) {
          overrides.warnings?.push(message);
        },
        info() {},
      },
      ...(overrides.now === undefined ? {} : { now: overrides.now }),
      ...(overrides.limit === undefined ? {} : { limit: overrides.limit }),
    });
    return { run, bench, log: attempts };
  }

  function readingModel(): ModelClient & { prompts: string[] } {
    return {
      prompts: [],
      async complete({ prompt }) {
        this.prompts.push(prompt);
        return modelJson({
          items: [
            { kind: "status", text: `Where ${threadOfPrompt(prompt)} stands.` },
          ],
        });
      },
    };
  }

  it("then the catch-up reads one that has a reply", async () => {
    const { run, bench } = catchUp(
      readingModel(),
      new Map([["thr-1", "I left the retry fix in the worktree."]]),
    );

    const report = await run();

    expect(report).toMatchObject({
      threads: 3,
      candidates: 1,
      attempted: 1,
      extracted: 1,
      created: 1,
      readThreadIds: ["thr-1"],
    });
    expect(
      (await bench.store.listItems({ status: "all" })).map((item) => [
        item.threadId,
        item.text,
      ]),
    ).toEqual([["thr-1", "Where thr-1 stands."]]);
  });

  it("then a read that yields no Status does not count as extracted", async () => {
    const log = attemptsLog();
    const clock = { at: new Date("2026-12-07T09:00:00.000Z") };
    const prompts: string[] = [];
    const model: ModelClient = {
      async complete({ prompt }) {
        prompts.push(prompt);
        return modelJson({
          items: [{ kind: "ask", text: "Which runner should it use?" }],
        });
      },
    };
    const { run, bench } = catchUp(
      model,
      new Map([["thr-1", "I went with the default runner."]]),
      { attempts: log, now: () => clock.at },
    );

    const first = await run();

    expect(first).toMatchObject({
      candidates: 1,
      attempted: 1,
      extracted: 0,
      noStatus: 1,
      readThreadIds: [],
    });
    expect(
      (await bench.store.listItems({ threadId: "thr-1", status: "all" })).map(
        (item) => `${item.kind}:${item.status}`,
      ),
    ).toEqual(["ask:open"]);
    expect(log.written.at(-1)?.["thr-1"]?.retryAt).toBeDefined();

    const second = await run();

    expect(second).toMatchObject({ backingOff: 1, attempted: 0 });
    expect(prompts).toHaveLength(1);
  });

  it("then a read that leaves a Status is extracted once and only once", async () => {
    const log = attemptsLog();
    const model = readingModel();
    const { run } = catchUp(
      model,
      new Map([["thr-1", "Nothing to report."]]),
      { attempts: log },
    );

    const first = await run();
    const second = await run();

    expect(first).toMatchObject({ extracted: 1, noStatus: 0 });
    expect(second).toMatchObject({ candidates: 0, attempted: 0 });
    expect(model.prompts).toHaveLength(1);
    expect(log.written.at(-1)).toEqual({});
  });

  it("then an empty reply needs no attempt record", async () => {
    const log = attemptsLog();
    const model = readingModel();
    const { run } = catchUp(
      model,
      new Map([
        ["thr-1", "   "],
        ["thr-2", "Done."],
      ]),
      { attempts: log },
    );

    const report = await run();

    expect(report).toMatchObject({ candidates: 1, emptyReply: 2, extracted: 1 });
    expect(log.written.at(-1)).toEqual({});
    expect(model.prompts).toHaveLength(1);
  });

  it("then a failed read is recorded and backs off before it is tried again", async () => {
    const log = attemptsLog();
    const clock = { at: new Date("2026-12-07T09:00:00.000Z") };
    let calls = 0;
    const model: ModelClient = {
      async complete() {
        calls += 1;
        throw new Error("HTTP 502: Host is not connected");
      },
    };
    const warnings: string[] = [];
    const { run } = catchUp(
      model,
      new Map([["thr-1", "I left the retry fix in the worktree."]]),
      { attempts: log, warnings, now: () => clock.at },
    );

    const first = await run();

    expect(first).toMatchObject({ extracted: 0, failed: 1, readThreadIds: [] });
    expect(warnings.join("\n")).toContain("catch-up for thr-1 failed");
    expect(log.written[0]?.["thr-1"]).toMatchObject({
      failures: 1,
      retryAt: new Date(
        clock.at.getTime() + failureBackoffMs(1),
      ).toISOString(),
    });

    const second = await run();

    expect(second).toMatchObject({ backingOff: 1, attempted: 0, candidates: 0 });
    expect(calls).toBe(1);

    clock.at = new Date(
      clock.at.getTime() + failureBackoffMs(1) + 1_000,
    );
    const third = await run();

    expect(third.failed).toBe(1);
    expect(calls).toBe(2);
    expect(log.written.at(-1)?.["thr-1"]?.failures).toBe(2);
    expect(failureBackoffMs(2)).toBeGreaterThan(failureBackoffMs(1));
    expect(failureBackoffMs(50)).toBe(4 * 60 * 60 * 1000);
  });

  it("then an unreadable reply also backs off instead of burning the model", async () => {
    const log = attemptsLog();
    const clock = { at: new Date("2026-12-07T09:00:00.000Z") };
    const bench = setup(readingModel());
    const run = createExtractionCatchUp({
      source: {
        async listOpenThreads() {
          return THREADS.slice(0, 1);
        },
        async latestReply() {
          throw new Error("HTTP 502: Host is not connected");
        },
      },
      store: bench.store,
      extraction: bench.extraction,
      attempts: log,
      log: { warn() {}, info() {} },
      now: () => clock.at,
    });

    const first = await run();
    const second = await run();

    expect(first).toMatchObject({ failed: 1, attempted: 0 });
    expect(second).toMatchObject({ backingOff: 1, failed: 0 });
    expect(log.written[0]?.["thr-1"]?.retryAt).toBeDefined();
  });

  it("then a closed picker Ask is not mistaken for extraction evidence", async () => {
    const { run, bench } = catchUp(
      readingModel(),
      new Map([["thr-1", "Which CI runner do you want?"]]),
    );
    const picked = await bench.store.createItem({
      threadId: "thr-1",
      kind: "ask",
      text: "Which CI runner do you want?",
      picker: { interactionId: "interaction-1", questionId: "question-1" },
    });
    await bench.store.closeItem(picked.id, { how: "answered" });

    const report = await run();

    expect(report.readThreadIds).toEqual(["thr-1"]);
    expect(
      (await bench.store.listItems({ threadId: "thr-1", status: "all" }))
        .map((item) => `${item.kind}:${item.status}`)
        .sort(),
    ).toEqual(["ask:closed", "status:open"]);
  });

  it("then a catch-up racing the backfill still leaves one open Status", async () => {
    const prompts: string[] = [];
    const model: ModelClient = {
      async complete({ prompt }) {
        prompts.push(prompt);
        await new Promise((resolve) => setTimeout(resolve, 5));
        return modelJson({
          items: [
            { kind: "status", text: `Where ${threadOfPrompt(prompt)} stands.` },
          ],
        });
      },
    };
    const bench = setup(model);
    const shared = createThreadQueue();
    const source: ThreadSource = {
      async listOpenThreads() {
        return THREADS.slice(0, 1);
      },
      async latestReply() {
        return "I left the retry fix in the worktree.";
      },
    };
    const backfill = createBackfill({
      source,
      extraction: bench.extraction,
      queue: shared,
      log: { warn() {}, info() {} },
    });
    const catchUp = createExtractionCatchUp({
      source,
      store: bench.store,
      extraction: bench.extraction,
      attempts: attemptsLog(),
      queue: shared,
      log: { warn() {}, info() {} },
    });

    const [backfilled, caughtUp] = await Promise.all([
      backfill(),
      catchUp(),
    ]);

    expect(backfilled.extracted + caughtUp.extracted).toBeGreaterThan(0);
    const statuses = (
      await bench.store.listItems({ threadId: "thr-1", status: "all" })
    ).filter((item) => item.kind === "status");
    expect(statuses.filter((item) => item.status === "open")).toHaveLength(1);
    expect(statuses.filter((item) => item.status === "closed")).toHaveLength(0);
  });

  it("then one run reads only its share and the next picks up the rest", async () => {
    const { run } = catchUp(
      readingModel(),
      new Map([
        ["thr-1", "first reply"],
        ["thr-2", "second reply"],
        ["thr-3", "third reply"],
      ]),
      { limit: 2 },
    );

    const first = await run();
    const second = await run();

    expect(first).toMatchObject({ candidates: 3, attempted: 2, beyondLimit: 1 });
    expect(first.readThreadIds).toHaveLength(2);
    expect(second).toMatchObject({ candidates: 1, attempted: 1, extracted: 1 });
    expect(first.readThreadIds).not.toContain(second.readThreadIds[0]);
  });

  it("then an attempt recorded without a backoff is retried", async () => {
    const log = attemptsLog({
      "thr-1": { at: "2026-12-01T00:00:00.000Z" },
    });
    const { run } = catchUp(
      readingModel(),
      new Map([["thr-1", "an older reply"]]),
      { attempts: log, limit: 1 },
    );

    const report = await run();

    expect(report.readThreadIds).toEqual(["thr-1"]);
  });

  it("then a shelved thread is not read", async () => {
    const { run } = catchUp(
      readingModel(),
      new Map([
        ["thr-1", "first reply"],
        ["thr-2", "second reply"],
      ]),
      { shelved: new Set(["thr-1"]) },
    );

    const report = await run();

    expect(report.readThreadIds).toEqual(["thr-2"]);
  });
});

describe("given a thread source over the bb sdk", () => {
  it("then it pages unarchived, visible threads and reads each latest reply", async () => {
    const { sdk, harness } = createFakeSdk({
      pluginId: "thread-inbox",
      overrides: {
        threads: {
          list: async () => [
            {
              id: "thr-1",
              projectId: "proj-1",
              title: "Ship the inbox",
              originPluginId: null,
            },
            {
              id: "thr-worker",
              projectId: "proj-1",
              title: "thread-inbox extraction",
              originPluginId: "thread-inbox",
            },
          ],
          output: async ({ threadId }: { threadId: string }) => ({
            output: `reply for ${threadId}`,
          }),
        },
      },
    });
    const source = createSdkThreadSource({ sdk }, "thread-inbox");

    const threads = await source.listOpenThreads();
    const reply = await source.latestReply("thr-1");

    expect(threads).toEqual([
      { id: "thr-1", projectId: "proj-1", title: "Ship the inbox" },
    ]);
    expect(reply).toBe("reply for thr-1");
    expect(harness.callsTo("threads.list")).toEqual([
      [{ archived: false, includeHidden: false, limit: 100, offset: 0 }],
    ]);
    expect(harness.callsTo("threads.output")).toEqual([[{ threadId: "thr-1" }]]);
  });
});
