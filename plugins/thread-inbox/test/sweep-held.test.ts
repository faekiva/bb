import { describe, expect, it } from "vitest";
import {
  createModelHeldReasons,
} from "../src/sweep/held.js";
import {
  buildHeldPrompt,
  type HeldPromptThread,
  parseHeldReasons,
} from "../src/sweep/prompts.js";
import {
  createSweepModel,
  MODELS,
  sweepItem,
  sweepThread,
  workspaceState,
} from "./sweep-fixtures.js";

const HELD = sweepThread({ id: "thr-held", title: "Retry the upload" });
const CHILD = sweepThread({
  id: "thr-child",
  title: "Child work",
  parentThreadId: "thr-held",
});

function promptThread(): HeldPromptThread {
  return {
    threadId: HELD.id,
    title: HELD.title,
    hold: {
      code: "uncommitted-work" as const,
      detail: "Uncommitted work in bb/work: M src/upload.ts",
    },
    lastReply: "I left the retry fix in the worktree.",
    facts: {
      thread: HELD,
      items: [
        sweepItem({
          id: "item-1",
          threadId: HELD.id,
          kind: "ask",
          text: "Should the retry cap be five?",
        }),
      ],
      descendants: [
        {
          threadId: CHILD.id,
          title: CHILD.title,
          items: [
            sweepItem({
              id: "item-2",
              threadId: CHILD.id,
              kind: "offer",
              text: "I can add the metrics dashboard.",
            }),
          ],
          workspace: workspaceState({
            path: "/repo/child",
            branch: "bb/child",
            uncommitted: [" M src/metrics.ts"],
            unpushed: [
              {
                sha: "abc1234",
                at: "2026-12-05T00:00:00.000Z",
                subject: "feat: emit upload metrics",
                body: "",
                paths: ["src/metrics.ts"],
              },
            ],
          }),
        },
      ],
      workspace: workspaceState({
        uncommitted: [" M src/upload.ts"],
        uncommittedDiff:
          "diff --git a/src/upload.ts b/src/upload.ts\n+  const attempt = 0;",
        unpushed: [
          {
            sha: "beef1234",
            at: "2026-12-05T00:00:00.000Z",
            subject: "fix: retry the upload",
            body: "",
            paths: ["src/upload.ts"],
          },
        ],
      }),
      landed: [
        {
          sha: "cafe1234",
          at: "2026-12-05T00:00:00.000Z",
          subject: "docs: unrelated",
          body: "",
          paths: ["docs/x.md"],
        },
      ],
      paths: [],
      laterThreads: [],
      events: [],
    },
  };
}

describe("given a held thread whose work is not anywhere else", () => {
  it("then the prompt carries the content, the descendants and their worktrees", () => {
    const prompt = buildHeldPrompt({ threads: [promptThread()] });

    expect(prompt).toContain("Retry the upload");
    expect(prompt).toContain("fix: retry the upload");
    expect(prompt).toContain("const attempt = 0;");
    expect(prompt).toContain("Should the retry cap be five?");
    expect(prompt).toContain("Child work");
    expect(prompt).toContain("I can add the metrics dashboard.");
    expect(prompt).toContain("feat: emit upload metrics");
    expect(prompt).toContain("bb/child");
    expect(prompt).toContain("never report a count of files or commits");
    expect(prompt).toContain("content already exists somewhere else");
  });

  it("then the written reason is what the Inbox shows", async () => {
    const model = createSweepModel([
      JSON.stringify({
        threads: [
          {
            id: HELD.id,
            reason:
              "The retry fix exists only in the worktree and never reached main.",
          },
        ],
      }),
    ]);
    const writer = createModelHeldReasons({ model, models: MODELS });

    const reasons = await writer.reasons([promptThread()]);

    expect(reasons.get(HELD.id)).toBe(
      "The retry fix exists only in the worktree and never reached main.",
    );
    expect(model.requests[0]?.model).toBe("neuralwatt/nw-flash-flex");
  });

  it("then an answer the model never gives keeps its fallback", async () => {
    const model = createSweepModel([
      JSON.stringify({ threads: [{ id: "other", reason: "Something." }] }),
    ]);
    const writer = createModelHeldReasons({ model, models: MODELS });

    const reasons = await writer.reasons([promptThread()]);

    expect(reasons.get(HELD.id)).toBeUndefined();
  });

  it("then a failed call is logged and leaves every fallback in place", async () => {
    const model = createSweepModel([]);
    const warnings: string[] = [];
    const writer = createModelHeldReasons({
      model,
      models: MODELS,
      log: { warn: (message) => warnings.push(message) },
    });

    const reasons = await writer.reasons([promptThread()]);

    expect(reasons.size).toBe(0);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("could not describe");
  });
});

describe("given the model's answer about several held threads", () => {
  it("then only usable entries survive", () => {
    expect(
      parseHeldReasons(
        JSON.stringify({
          threads: [
            { id: "thr-a", reason: "  Only in the worktree.  " },
            { id: "thr-b", reason: "" },
            { reason: "no id" },
            "not an object",
          ],
        }),
      ),
    ).toEqual(new Map([["thr-a", "Only in the worktree."]]));
  });

  it("then a long reason is clamped instead of filling the pane", () => {
    const reasons = parseHeldReasons(
      JSON.stringify({ threads: [{ id: "thr-a", reason: "x".repeat(900) }] }),
    );
    expect(reasons.get("thr-a")?.length).toBeLessThanOrEqual(320);
  });
});
