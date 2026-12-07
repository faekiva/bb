import { describe, expect, it } from "vitest";
import {
  discoverPullRequests,
  MAX_TARGETS_PER_CALL,
} from "../src/prs/discover.js";
import type { InboxThread } from "../src/read/inbox-threads.js";

function threads(count: number): readonly InboxThread[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `thr-${String(index)}`,
    title: `Thread ${String(index)}`,
    parentThreadId: null,
    shelved: false,
  }));
}

describe("given more open thread branches on one machine than one host call takes", () => {
  it("then they are read in chunks instead of failing the whole host", async () => {
    const calls: number[] = [];
    const scan = await discoverPullRequests(
      {
        workspaces: {
          async workspaceFor(threadId) {
            return {
              path: `/repo/${threadId}`,
              hostId: "host-1",
              branchName: "feature/observed",
              defaultBranch: "main",
            };
          },
        },
        host: {
          async observePullRequests({ targets }) {
            calls.push(targets.length);
            return {
              results: targets.map((target) => ({
                path: target.path,
                branch: target.branch,
                number: target.number ?? null,
                pr: null,
                problem: null,
              })),
            };
          },
        },
      },
      threads(MAX_TARGETS_PER_CALL + 1),
    );

    expect(calls).toEqual([MAX_TARGETS_PER_CALL, 1]);
    expect(scan.checked).toHaveLength(MAX_TARGETS_PER_CALL + 1);
    expect(scan.found).toEqual([]);
    expect(scan.problems).toEqual([]);
  });

  it("then a chunk that fails reports its own threads and leaves the rest checked", async () => {
    let call = 0;
    const scan = await discoverPullRequests(
      {
        workspaces: {
          async workspaceFor(threadId) {
            return {
              path: `/repo/${threadId}`,
              hostId: "host-1",
              branchName: "feature/observed",
              defaultBranch: "main",
            };
          },
        },
        host: {
          async observePullRequests({ targets }) {
            call += 1;
            if (call === 1) throw new Error("the machine refused the command");
            return {
              results: targets.map((target) => ({
                path: target.path,
                branch: target.branch,
                number: target.number ?? null,
                pr: null,
                problem: null,
              })),
            };
          },
        },
      },
      threads(MAX_TARGETS_PER_CALL + 1),
    );

    expect(scan.problems).toHaveLength(MAX_TARGETS_PER_CALL);
    expect(scan.problems[0]?.problem).toContain(
      "the machine refused the command",
    );
    expect(scan.checked).toHaveLength(MAX_TARGETS_PER_CALL + 1);
  });
});
