import { describe, expect, it } from "vitest";
import type {
  CommandOptions,
  CommandResult,
  FilingHostDeps,
} from "../src/filing/host/entry.js";
import { sweepHostHandlers } from "../src/sweep/host/entry.js";

type Reply = CommandResult | ((options: CommandOptions) => CommandResult);

function ok(stdout: string): CommandResult {
  return { code: 0, stdout, stderr: "" };
}

function fail(stderr: string): CommandResult {
  return { code: 128, stdout: "", stderr };
}

function deps(
  replies: Record<string, Reply>,
  existing: readonly string[] = [],
): {
  deps: FilingHostDeps;
  calls: string[][];
} {
  const calls: string[][] = [];
  const filing: FilingHostDeps = {
    fs: {
      exists: async (path) => existing.includes(path),
      isDirectory: async () => true,
      readdir: async () => [],
      readFile: async () => "",
    },
    run: async (argv) => {
      calls.push([...argv]);
      const key = argv.slice(0, 3).join(" ");
      const reply = replies[key] ?? replies[argv.slice(0, 2).join(" ")];
      if (reply === undefined) return fail(`no canned reply for ${key}`);
      return typeof reply === "function" ? reply({ cwd: "/repo" }) : reply;
    },
    env: () => undefined,
    homedir: () => "/home/kiva",
    fetch: async () => new Response(""),
  };
  return { deps: filing, calls };
}

const COMMIT_LOG = [
  "abc1234def\u001f2026-12-06T10:00:00-06:00\u001fdocs: rewrite the runbook\u001e",
  "",
  "docs/runbook.md",
  "docs/index.md",
  "",
  "fed4321abc\u001f2026-12-05T09:00:00-06:00\u001fMerge pull request #3\u001e",
  "beef999zzz\u001f2026-12-04T09:00:00-06:00\u001ffix: keep the retry\u001e",
  "",
  "src/retry.ts",
  "",
].join("\n");

describe("given a thread's checkout with work that never left the machine", () => {
  it("then the state names the branch, the uncommitted paths, the diff and the unpushed commits", async () => {
    const { deps: host } = deps({
      "git rev-parse --show-toplevel": ok("/repo/wt\n"),
      "git rev-parse --abbrev-ref": ok("bb/thread-triage\n"),
      "git symbolic-ref --short": ok("origin/main\n"),
      "git status --porcelain": ok(" M src/upload.ts\n?? notes.md\n"),
      "git rev-parse --verify": ok("1111111\n"),
      "git diff HEAD": ok("diff --git a/src/upload.ts b/src/upload.ts\n+retry\n"),
      "git log --max-count=40": ok(COMMIT_LOG),
    }, ["/repo/wt"]);

    const state = await sweepHostHandlers(host).workspaceState({
      path: "/repo/wt",
    });

    expect(state).toMatchObject({
      path: "/repo/wt",
      root: "/repo/wt",
      branch: "bb/thread-triage",
      defaultBranch: "main",
      uncommitted: ["M src/upload.ts", "?? notes.md"],
      problem: null,
    });
    expect(state.uncommittedDiff).toContain("+retry");
    expect(state.unpushed.map((commit) => commit.subject)).toEqual([
      "docs: rewrite the runbook",
      "Merge pull request #3",
      "fix: keep the retry",
    ]);
    expect(state.unpushed[0]?.paths).toEqual([
      "docs/runbook.md",
      "docs/index.md",
    ]);
    expect(state.unpushed[2]?.paths).toEqual(["src/retry.ts"]);
  });

  it("then a directory that is not a repository has nothing to lose", async () => {
    const { deps: host } = deps({
      "git rev-parse --show-toplevel": fail("not a git repository"),
    }, ["/tmp/plain"]);

    expect(
      await sweepHostHandlers(host).workspaceState({ path: "/tmp/plain" }),
    ).toEqual({
      path: "/tmp/plain",
      root: null,
      branch: null,
      defaultBranch: null,
      uncommitted: [],
      uncommittedDiff: "",
      unpushed: [],
      problem: null,
    });
  });

  it("then a checkout git cannot read says so instead of claiming it is clean", async () => {
    const { deps: host } = deps({
      "git rev-parse --show-toplevel": ok("/repo/wt\n"),
      "git rev-parse --abbrev-ref": ok("bb/work\n"),
      "git symbolic-ref --short": fail("no origin"),
      "git status --porcelain": fail("fatal: index is locked"),
    }, ["/repo/wt"]);

    const state = await sweepHostHandlers(host).workspaceState({
      path: "/repo/wt",
    });

    expect(state.problem).toContain("could not read the checkout's status");
    expect(state.uncommitted).toEqual([]);
  });
});

describe("given main has moved since an item opened", () => {  it("then the commits and the path probes come back for the judge", async () => {
    const { deps: host, calls } = deps(
      {
        "git rev-parse --show-toplevel": ok("/repo/wt\n"),
        "git rev-parse --verify": ok("refs/remotes/origin/main\n"),
        "git log origin/main": ok(COMMIT_LOG),
      },
      ["/repo/wt", "/repo/wt/docs/runbook.md"],
    );

    const landed = await sweepHostHandlers(host).landedSince({
      path: "/repo/wt",
      since: "2026-12-01T00:00:00.000Z",
      probePaths: ["docs/runbook.md", "docs/gone.md", "../../etc/passwd", "/etc/x"],
    });

    expect(landed.commits.map((commit) => commit.subject)).toEqual([
      "docs: rewrite the runbook",
      "Merge pull request #3",
      "fix: keep the retry",
    ]);
    expect(landed.paths).toEqual([
      { path: "docs/runbook.md", exists: true },
      { path: "docs/gone.md", exists: false },
      { path: "../../etc/passwd", exists: false },
      { path: "/etc/x", exists: false },
    ]);
    expect(landed.problem).toBeNull();
    expect(calls.some((argv) => argv.includes("--since=2026-12-01T00:00:00.000Z"))).toBe(
      true,
    );
  });

  it("then a checkout with no main says what it could not read", async () => {
    const { deps: host } = deps({
      "git rev-parse --show-toplevel": ok("/repo/wt\n"),
      "git rev-parse --verify": fail("no such ref"),
    }, ["/repo/wt"]);

    const landed = await sweepHostHandlers(host).landedSince({
      path: "/repo/wt",
      since: "2026-12-01T00:00:00.000Z",
      probePaths: [],
    });

    expect(landed).toEqual({
      commits: [],
      paths: [],
      problem: "the checkout has no main branch to read what landed",
    });
  });
});

describe("given an environment recorded ready whose worktree was swept", () => {
  it("then its state names the missing checkout instead of reading as a clean one", async () => {
    const { deps: host, calls } = deps({}, []);

    expect(
      await sweepHostHandlers(host).workspaceState({ path: "/repo/gone" }),
    ).toEqual({
      path: "/repo/gone",
      root: null,
      branch: null,
      defaultBranch: null,
      uncommitted: [],
      uncommittedDiff: "",
      unpushed: [],
      problem: "its worktree at /repo/gone no longer exists",
    });
    expect(calls).toEqual([]);
  });

  it("then what landed on main cannot be read, and the reason says why", async () => {
    const { deps: host, calls } = deps({}, []);

    expect(
      await sweepHostHandlers(host).landedSince({
        path: "/repo/gone",
        since: "2026-12-01T00:00:00.000Z",
        probePaths: ["docs/runbook.md"],
      }),
    ).toEqual({
      commits: [],
      paths: [],
      problem: "its worktree at /repo/gone no longer exists",
    });
    expect(calls).toEqual([]);
  });
});

describe("given a checkout git cannot be run in at all", () => {
  it("then the state reports the failure instead of claiming nothing would be lost", async () => {
    const host: FilingHostDeps = {
      fs: {
        exists: async () => true,
        isDirectory: async () => true,
        readdir: async () => [],
        readFile: async () => "",
      },
      run: async () => {
        throw new Error("spawn git EACCES");
      },
      env: () => undefined,
      homedir: () => "/home/kiva",
      fetch: async () => new Response(""),
    };

    const state = await sweepHostHandlers(host).workspaceState({
      path: "/repo/wt",
    });

    expect(state.problem).toContain("could not run in /repo/wt");
    expect(state.uncommitted).toEqual([]);
    expect(state.unpushed).toEqual([]);
  });
});
