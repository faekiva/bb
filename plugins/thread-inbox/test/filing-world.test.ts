import { describe, expect, it } from "vitest";
import type { InspectOutput } from "../src/filing/host-contract.js";
import type { ThreadWorkspace } from "../src/filing/workspaces.js";
import { createWorldSource, WORLD_TTL_MS } from "../src/filing/world.js";

const SWEPT = "/repo/gone";
const GONE = "its worktree at /repo/gone no longer exists";

function workspace(path = SWEPT): ThreadWorkspace {
  return {
    path,
    hostId: "host-1",
    branchName: "bb/thread-triage",
    defaultBranch: "main",
  };
}

interface Bench {
  worldFor(threadId: string): ReturnType<
    ReturnType<typeof createWorldSource>["worldFor"]
  >;
  warnings: string[];
  inspected: string[];
  advance(ms: number): void;
}

function bench(
  options: {
    workspace?: ThreadWorkspace | null;
    inspect?: (path: string) => Promise<InspectOutput>;
  } = {},
): Bench {
  const warnings: string[] = [];
  const inspected: string[] = [];
  let clock = 0;
  const found =
    options.workspace === undefined ? workspace() : options.workspace;
  const source = createWorldSource({
    host: {
      inspect: async ({ path }) => {
        inspected.push(path);
        if (options.inspect !== undefined) return options.inspect(path);
        return {
          workspace: { present: false, reason: GONE },
          repo: null,
          substrate: null,
          store: { state: "unknown", reason: GONE },
        };
      },
    },
    workspaces: { workspaceFor: async () => found },
    substrateDir: async () => null,
    log: {
      warn(message) {
        warnings.push(message);
      },
    },
    now: () => clock,
  });
  return {
    worldFor: (threadId) => source.worldFor(threadId),
    warnings,
    inspected,
    advance(ms) {
      clock += ms;
    },
  };
}

describe("given two threads whose shared worktree was swept", () => {
  it("then both are unavailable with the reason and the failure is reported once", async () => {
    const fake = bench();

    const first = await fake.worldFor("thr-1");
    const second = await fake.worldFor("thr-2");

    expect(first).toEqual({ world: null, reason: GONE });
    expect(second).toEqual({ world: null, reason: GONE });
    expect(fake.inspected).toEqual([SWEPT]);
    expect(fake.warnings).toEqual([
      `thread-inbox cannot file from ${SWEPT}: ${GONE}`,
    ]);
  });

  it("then the same thread is not inspected again inside the window", async () => {
    const fake = bench();

    await fake.worldFor("thr-1");
    fake.advance(WORLD_TTL_MS - 1);
    await fake.worldFor("thr-1");
    expect(fake.inspected).toEqual([SWEPT]);

    fake.advance(WORLD_TTL_MS);
    await fake.worldFor("thr-1");
    expect(fake.inspected).toEqual([SWEPT, SWEPT]);
  });
});

describe("given a thread with no workspace at all", () => {
  it("then it has no world, no reason and no warning", async () => {
    const fake = bench({ workspace: null });

    expect(await fake.worldFor("thr-1")).toEqual({ world: null, reason: null });
    expect(fake.inspected).toEqual([]);
    expect(fake.warnings).toEqual([]);
  });
});

describe("given a workspace that is still there", () => {
  it("then the world carries its repo, plans and store", async () => {
    const fake = bench({
      inspect: async () => ({
        workspace: { present: true, reason: null },
        repo: {
          root: "/repo",
          forge: "forgejo",
          host: "mira.example.test",
          repo: "faekiva/monorepo",
          problem: null,
        },
        substrate: {
          root: "/repo",
          plans: [{ slug: "thread-triage", nodes: ["TT1"] }],
        },
        store: { state: "reachable", reason: null },
      }),
    });

    const lookup = await fake.worldFor("thr-1");

    expect(lookup.reason).toBeNull();
    expect(lookup.world).toMatchObject({
      hostId: "host-1",
      workspacePath: SWEPT,
      store: { state: "reachable" },
      repo: { root: "/repo", repo: "faekiva/monorepo" },
    });
    expect(fake.warnings).toEqual([]);
  });
});

describe("given a host that cannot answer at all", () => {
  it("then the world degrades to unknown and says so once", async () => {
    const fake = bench({
      inspect: async () => {
        throw new Error("the machine is not connected");
      },
    });

    const lookup = await fake.worldFor("thr-1");

    expect(lookup.world).toMatchObject({
      repo: null,
      substrate: null,
      store: {
        state: "unknown",
        reason: "the machine is not connected",
      },
    });
    expect(fake.warnings).toEqual([
      "thread-inbox could not inspect /repo/gone for filing: the machine is not connected",
    ]);
  });
});
