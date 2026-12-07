import { createFakeSdk } from "@get-bb/plugin-sdk/testing";
import { describe, expect, it } from "vitest";
import type { ExtractionDeps } from "../src/extraction/extract.js";
import { createFocusRegistry } from "../src/focus.js";
import {
  createBackfill,
  type BackfillThread,
  type ThreadSource,
} from "../src/lifecycle/backfill.js";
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
