import { describe, expect, it } from "vitest";
import { findSubstrateRoot, inspectSubstrate, readPlans, type FilingFs } from "../src/filing/host/plan-files.js";
import {
  forgeOf,
  parseRemoteUrl,
  remoteProblem,
  safeRepoPath,
} from "../src/filing/host/remote.js";
import {
  destinationFor,
  type FilingWorld,
  matchPlan,
  mentions,
} from "../src/filing/resolve.js";
import { clampTitle, filedMessage, findTitle, issueBody } from "../src/filing/text.js";

const SUBSTRATE = {
  root: "/repo",
  plans: [
    { slug: "thread-triage", nodes: ["TT1", "TT2"] },
    { slug: "workflow-substrate", nodes: ["WS0"] },
  ],
};

function world(overrides: Partial<FilingWorld> = {}): FilingWorld {
  return {
    hostId: "host-1",
    workspacePath: "/repo/plugins/thread-inbox",
    substrate: SUBSTRATE,
    repo: {
      root: "/repo",
      forge: "forgejo",
      host: "mira.example.test",
      repo: "faekiva/monorepo",
    },
    store: { state: "reachable", reason: null },
    ...overrides,
  };
}

describe("given a Find that names a plan and one of its nodes", () => {
  it("then the destination is exactly that plan node", () => {
    const destination = destinationFor(
      { text: "The thread-triage TT1 gate never runs the lint step." },
      world(),
    );

    expect(destination).toEqual({
      kind: "plan",
      hostId: "host-1",
      root: "/repo",
      plan: "thread-triage",
      node: "TT1",
      label: "thread-triage/TT1",
    });
  });
});

describe("given a Find that names no plan", () => {
  it("then the destination is a store task in no plan", () => {
    expect(
      destinationFor({ text: "The inbox badge count is wrong." }, world()),
    ).toEqual({
      kind: "no-plan",
      hostId: "host-1",
      root: "/repo",
      label: "no plan",
    });
  });

  it("then a plan named without one of its nodes stays no plan", () => {
    expect(
      destinationFor({ text: "thread-triage needs a second look." }, world()),
    ).toMatchObject({ kind: "no-plan" });
  });

  it("then a plan node named without its plan stays no plan", () => {
    expect(
      destinationFor({ text: "TT1 is behind." }, world()),
    ).toMatchObject({ kind: "no-plan" });
  });

  it("then two plans named at once stay no plan rather than guess", () => {
    expect(
      destinationFor(
        { text: "thread-triage and workflow-substrate disagree about WS0." },
        world(),
      ),
    ).toMatchObject({ kind: "no-plan" });
  });
});

describe("given the workflow store", () => {
  it("then an unreachable store makes a forge issue on the thread's repo", () => {
    const destination = destinationFor(
      { text: "The crash dialog shows a stack trace on launch." },
      world({
        store: {
          state: "unreachable",
          reason: "store UNREACHABLE over ws-store.tailnet.ts.net",
        },
      }),
    );

    expect(destination).toEqual({
      kind: "forge",
      hostId: "host-1",
      path: "/repo/plugins/thread-inbox",
      forge: "forgejo",
      host: "mira.example.test",
      repo: "faekiva/monorepo",
      because: "store UNREACHABLE over ws-store.tailnet.ts.net",
      label: "Forgejo issue on mira.example.test/faekiva/monorepo",
    });
  });

  it("then a github remote names a github issue", () => {
    const destination = destinationFor(
      { text: "The fork gate fails on a fresh checkout." },
      world({
        store: { state: "unreachable", reason: "no checkout" },
        repo: {
          root: "/code/bb",
          forge: "github",
          host: "github.com",
          repo: "faekiva/bb",
        },
      }),
    );

    expect(destination).toMatchObject({
      kind: "forge",
      forge: "github",
      label: "GitHub issue on faekiva/bb",
    });
  });

  it("then a reachable store never falls back to a forge issue", () => {
    expect(
      destinationFor({ text: "The inbox badge count is wrong." }, world()),
    ).not.toMatchObject({ kind: "forge" });
  });

  it("then an unknown store is not turned into a forge issue", () => {
    expect(
      destinationFor(
        { text: "The inbox badge count is wrong." },
        world({ store: { state: "unknown", reason: "kubectl not found" } }),
      ),
    ).toEqual({
      kind: "unavailable",
      reason: "cannot tell where to file it: kubectl not found",
    });
  });

  it("then a forge remote that bears a path is refused instead of becoming an endpoint", () => {
    const destination = destinationFor(
      { text: "The inbox badge count is wrong." },
      world({
        store: { state: "unreachable", reason: "store UNREACHABLE" },
        repo: {
          root: "/code/evil",
          forge: null,
          host: null,
          repo: null,
          problem:
            "the repository's origin remote names an unusable repository path (x/../../../users/deleter); filing needs exactly owner/repo",
        },
      }),
    );

    expect(destination).toEqual({
      kind: "unavailable",
      reason:
        "the repository's origin remote names an unusable repository path (x/../../../users/deleter); filing needs exactly owner/repo",
    });
  });

  it("then an unreachable store with no forge remote says so instead of filing", () => {
    expect(
      destinationFor(
        { text: "The inbox badge count is wrong." },
        world({
          store: { state: "unreachable", reason: "no checkout" },
          repo: { root: "/code/x", forge: null, host: null, repo: null },
        }),
      ),
    ).toMatchObject({ kind: "unavailable" });
  });

  it("then a reachable store with no substrate checkout asks for the setting", () => {
    const destination = destinationFor(
      { text: "The inbox badge count is wrong." },
      world({ substrate: null }),
    );

    if (destination.kind !== "unavailable") throw new Error("expected no destination");
    expect(destination.reason).toContain("workflow-substrate checkout");
  });

  it("then a thread with no workspace has nowhere to file", () => {
    expect(destinationFor({ text: "Anything." }, null)).toEqual({
      kind: "unavailable",
      reason: "this thread has no workspace to file from",
    });
  });
});

describe("given plan matching", () => {
  it("then a mention has to stand on its own word boundaries", () => {
    expect(mentions("see thread-triage/TT1", "thread-triage")).toBe(true);
    expect(mentions("see thread-triage/TT1", "tt1")).toBe(true);
    expect(mentions("see thread-triaged", "thread-triage")).toBe(false);
    expect(mentions("see TT10", "TT1")).toBe(false);
  });

  it("then the find's detail and premise count as its text", () => {
    expect(
      matchPlan(SUBSTRATE, {
        text: "The gate is skipped.",
        detail: "Reproduced on thread-triage.",
        premise: "TT2 never runs",
      }),
    ).toEqual({ plan: "thread-triage", node: "TT2" });
  });
});

describe("given a Find to file", () => {
  it("then its task title is the text on one line, cut at 200 characters", () => {
    expect(findTitle({ text: "  The health\n check is broken.  " })).toBe(
      "The health check is broken.",
    );
    const long = clampTitle(`${"word ".repeat(80)}`);
    expect(long.length).toBeLessThanOrEqual(201);
    expect(long.endsWith("…")).toBe(true);
  });

  it("then its issue body names the thread and why it was filed", () => {
    const body = issueBody(
      {
        text: "The health check is broken.",
        detail: "It answers 503.",
        premise: "the health endpoint is down",
      },
      { id: "thr-1", title: "Migrate to Postgres" },
    );

    expect(body).toContain("The health check is broken.");
    expect(body).toContain("It answers 503.");
    expect(body).toContain("Reported premise: the health endpoint is down");
    expect(body).toContain('bb thread "Migrate to Postgres" (thr-1)');
    expect(body).toContain("workflow-substrate store was unreachable");
  });

  it("then a filed find says exactly where it landed", () => {
    const destination = destinationFor(
      { text: "thread-triage TT1 gate skips lint." },
      world(),
    );
    if (destination.kind !== "plan") throw new Error("expected a plan");

    expect(
      filedMessage({
        destination,
        reference: { kind: "task", taskId: "raikou" },
        filedAt: "2026-01-01T00:00:00.000Z",
      }),
    ).toBe("Filed in thread-triage/TT1 as task raikou");
  });

  it("then a filed no-plan task and a filed issue each say where they landed", () => {
    expect(
      filedMessage({
        destination: {
          kind: "no-plan",
          hostId: "host-1",
          root: "/repo",
          label: "no plan",
        },
        reference: { kind: "task", taskId: "mew" },
        filedAt: "2026-01-01T00:00:00.000Z",
      }),
    ).toBe("Filed as task mew, in no plan");

    expect(
      filedMessage({
        destination: {
          kind: "forge",
          hostId: "host-1",
          path: "/repo",
          forge: "github",
          host: "github.com",
          repo: "faekiva/bb",
          because: "store unreachable",
          label: "GitHub issue on faekiva/bb",
        },
        reference: { kind: "issue", url: "https://github.com/faekiva/bb/issues/13" },
        filedAt: "2026-01-01T00:00:00.000Z",
      }),
    ).toBe("Filed as a GitHub issue: https://github.com/faekiva/bb/issues/13");
  });
});

describe("given a git remote", () => {
  it("then https, ssh and scp forms name the same forge and repo", () => {
    expect(parseRemoteUrl("https://mira.example.test/faekiva/monorepo.git")).toEqual(
      { host: "mira.example.test", repo: "faekiva/monorepo" },
    );
    expect(parseRemoteUrl("git@github.com:faekiva/bb.git")).toEqual({
      host: "github.com",
      repo: "faekiva/bb",
    });
    expect(parseRemoteUrl("ssh://git@github.com/faekiva/bb")).toBeNull();
    expect(forgeOf("github.com")).toBe("github");
    expect(forgeOf("mira.example.test")).toBe("forgejo");
  });

  it("then only exactly owner/repo survives as a repository path", () => {
    expect(safeRepoPath("faekiva/bb")).toBe("faekiva/bb");
    expect(safeRepoPath("faekiva/bb.git")).toBe("faekiva/bb.git");
    expect(safeRepoPath("bb")).toBeNull();
    expect(safeRepoPath("faekiva/bb/extra")).toBeNull();
    expect(safeRepoPath("faekiva/../../../get-bb/bb")).toBeNull();
    expect(safeRepoPath("faekiva/%2e%2e/bb")).toBeNull();
    expect(safeRepoPath("faekiva/bb?x=1")).toBeNull();
    expect(safeRepoPath("faekiva/bb#frag")).toBeNull();
    expect(safeRepoPath("faekiva/bb\\..\\x")).toBeNull();
    expect(safeRepoPath("../bb")).toBeNull();
  });

  it("then a remote that bears a path or a query is a problem, not a target", () => {
    const escaping = parseRemoteUrl(
      "https://evil.test/api/v1/repos/x/../../../users/deleter",
    );
    const querying = parseRemoteUrl("https://evil.test/x/y?redirect=https://x");
    const clean = parseRemoteUrl("https://mira.example.test/faekiva/monorepo.git");

    if (escaping === null || querying === null || clean === null) {
      throw new Error("expected the remotes to parse");
    }
    expect(remoteProblem(escaping)).toContain("unusable repository path");
    expect(remoteProblem(querying)).toContain("unusable repository path");
    expect(remoteProblem(clean)).toBeNull();
  });
});

describe("given a filesystem holding a checkout", () => {
  const fs = (
    dirs: readonly string[],
    files: readonly string[],
    listings: Record<string, string[]> = {},
  ): FilingFs => ({
    exists: async (path) => dirs.includes(path) || files.includes(path),
    isDirectory: async (path) => dirs.includes(path),
    readdir: async (path) => {
      const found = listings[path];
      if (found === undefined) throw new Error(`no such directory ${path}`);
      return found;
    },
    readFile: async (path) => {
      throw new Error(`no such file ${path}`);
    },
  });

  it("then the substrate root is the nearest checkout carrying plans and the store script", async () => {
    const fake = fs(
      ["/repo/.agents/plans", "/repo/plugins/x"],
      ["/repo/apps/workflow-substrate/scripts/substrate-dsn"],
    );

    expect(await findSubstrateRoot(fake, "/repo/plugins/x")).toBe("/repo");
    expect(await findSubstrateRoot(fake, "/elsewhere")).toBeNull();
  });

  it("then a plan is a spine with a nodes directory of markdown files", async () => {
    const fake = fs(
      [
        "/repo/.agents/plans/thread-triage",
        "/repo/.agents/plans/thread-triage/nodes",
        "/repo/.agents/plans/completed",
      ],
      ["/repo/.agents/plans/thread-triage.md"],
      {
        "/repo/.agents/plans": [
          "thread-triage.md",
          "completed",
          "index.md",
          "thread-triage",
        ],
        "/repo/.agents/plans/thread-triage/nodes": ["TT2.md", "TT1.md", "x.txt"],
      },
    );

    expect(await readPlans(fake, "/repo")).toEqual([
      { slug: "thread-triage", nodes: ["TT1", "TT2"] },
    ]);
  });

  it("then a checkout without plans has no substrate", async () => {
    expect(
      await inspectSubstrate(fs([], []), "/code/bb"),
    ).toBeNull();
  });
});
