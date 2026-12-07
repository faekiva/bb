import { describe, expect, it } from "vitest";
import {
  actionableItems,
  holdOfContent,
  holdOfThread,
  plainHoldReason,
  statusItems,
} from "../src/sweep/assess.js";
import { sweepItem, sweepThread, workspaceState } from "./sweep-fixtures.js";

const clean = sweepThread({ id: "thr-1" });
const status = sweepItem({
  id: "item-status",
  kind: "status",
  text: "Waiting on the review.",
});

function contentCode(input: { lastReply: string | null }): string | null {
  return (
    holdOfContent({
      workspace: workspaceState(),
      lastReply: input.lastReply,
      interactions: 0,
    })?.code ?? null
  );
}

describe("given a thread that finished with nothing waiting on it", () => {
  it("then a Status line does not count as an actionable open item", () => {
    expect(actionableItems([status])).toEqual([]);
    expect(statusItems([status])).toHaveLength(1);
    expect(
      holdOfThread({
        thread: clean,
        openItems: [status],
        openDescendants: [],
      }),
    ).toBeNull();
  });

  it("then the five negative fixtures each keep their own condition", () => {
    const running = holdOfThread({
      thread: sweepThread({ id: "thr-running", status: "active" }),
      openItems: [status],
      openDescendants: [],
    });
    const offer = holdOfThread({
      thread: clean,
      openItems: [
        status,
        sweepItem({
          id: "item-offer",
          kind: "offer",
          text: "I can also tidy the docs.",
        }),
      ],
      openDescendants: [],
    });
    const pullRequest = holdOfThread({
      thread: clean,
      openItems: [
        status,
        sweepItem({ id: "item-pr", kind: "pr", text: "PR #12 is open." }),
      ],
      openDescendants: [],
    });
    const unpushed = holdOfContent({
      workspace: workspaceState({
        unpushed: [
          {
            sha: "abc1234",
            at: "2026-12-05T00:00:00.000Z",
            subject: "fix: keep the retry",
            body: "",
            paths: ["src/retry.ts"],
          },
        ],
      }),
      lastReply: "Done.",
      interactions: 0,
    });
    const child = holdOfThread({
      thread: clean,
      openItems: [status],
      openDescendants: [{ threadId: "thr-child", title: "Child work" }],
    });

    expect(running?.code).toBe("running");
    expect(offer?.code).toBe("open-items");
    expect(offer?.detail).toContain("I can also tidy the docs.");
    expect(pullRequest?.code).toBe("open-pull-request");
    expect(unpushed?.code).toBe("unpushed-commits");
    expect(child?.code).toBe("open-descendants");
    expect(child?.detail).toContain("Child work");
  });

  it("then uncommitted work holds under its own condition", () => {
    expect(
      holdOfContent({
        workspace: workspaceState({ uncommitted: [" M src/app.ts"] }),
        lastReply: "Done.",
        interactions: 0,
      })?.code,
    ).toBe("uncommitted-work");
  });

  it("then a pending interaction and an empty reply each hold", () => {
    expect(
      holdOfContent({
        workspace: workspaceState(),
        lastReply: "Done.",
        interactions: 1,
      })?.code,
    ).toBe("pending-interaction");
    expect(contentCode({ lastReply: "" })).toBe("empty-last-reply");
    expect(contentCode({ lastReply: null })).toBe("empty-last-reply");
  });

  it("then a failed turn, a failed last turn and queued work each hold", () => {
    expect(
      holdOfThread({
        thread: sweepThread({ id: "thr-failed", status: "error" }),
        openItems: [status],
        openDescendants: [],
      })?.code,
    ).toBe("running");
    expect(
      holdOfThread({
        thread: sweepThread({ id: "thr-failure", failure: "provisioning" }),
        openItems: [status],
        openDescendants: [],
      })?.code,
    ).toBe("failed-turn");
    expect(
      holdOfThread({
        thread: sweepThread({ id: "thr-queued", queuedMessageCount: 1 }),
        openItems: [status],
        openDescendants: [],
      })?.code,
    ).toBe("pending-interaction");
  });

  it("then a thread whose items were never read is not called finished", () => {
    expect(
      holdOfThread({ thread: clean, openItems: [], openDescendants: [] })?.code,
    ).toBe("not-extracted");
  });

  it("then an unreadable checkout holds instead of archiving on a guess", () => {
    expect(
      holdOfContent({
        workspace: workspaceState({ problem: "git could not read it" }),
        lastReply: "Done.",
        interactions: 0,
      })?.code,
    ).toBe("workspace-unreadable");
  });

  it("then a clean checkout with a reply leaves nothing to hold", () => {
    expect(contentCode({ lastReply: "Done, nothing else to do." })).toBeNull();
  });

  it("then every condition has a plain sentence to fall back on", () => {
    for (const hold of [
      { code: "running" as const, detail: "It is active, not idle." },
      {
        code: "uncommitted-work" as const,
        detail: " M nixfiles/hosts/sachi.nix",
      },
      {
        code: "open-descendants" as const,
        detail: 'Its child thread "Docs" is still open.',
      },
    ]) {
      const sentence = plainHoldReason(hold);
      expect(sentence.length).toBeGreaterThan(20);
      expect(sentence).not.toContain("undefined");
    }
  });
});
