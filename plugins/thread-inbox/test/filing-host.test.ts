import { join } from "node:path";
import { experimental_createHostEntryHarness } from "@get-bb/plugin-sdk/testing/host";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  type CommandOptions,
  type CommandResult,
  type FilingHostDeps,
  filingHostEntry,
} from "../src/filing/host/entry.js";
import type { FilingFs } from "../src/filing/host/plan-files.js";

const SCRIPT = "/repo/apps/workflow-substrate/scripts/substrate-dsn";
const PLANS = join("/repo", ".agents", "plans");

interface FakeDepsOptions {
  dirs?: readonly string[];
  files?: readonly string[];
  listings?: Record<string, string[]>;
  contents?: Record<string, string>;
  env?: Record<string, string>;
  results?: Record<string, CommandResult>;
  fetch?: typeof fetch;
}

interface Recorded {
  argv: readonly string[];
  options: CommandOptions;
}

function fakeDeps(options: FakeDepsOptions = {}) {
  const calls: Recorded[] = [];
  const dirs = options.dirs ?? [];
  const files = options.files ?? [];
  const listings = options.listings ?? {};
  const contents = options.contents ?? {};
  const results = options.results ?? {};
  const fs: FilingFs = {
    exists: async (path) => dirs.includes(path) || files.includes(path),
    isDirectory: async (path) => dirs.includes(path),
    readdir: async (path) => {
      const found = listings[path];
      if (found === undefined) throw new Error(`no such directory ${path}`);
      return found;
    },
    readFile: async (path) => {
      const found = contents[path];
      if (found === undefined) throw new Error(`no such file ${path}`);
      return found;
    },
  };
  const deps: FilingHostDeps = {
    fs,
    run: async (argv, runOptions) => {
      calls.push({ argv: [...argv], options: runOptions });
      const found = results[argv.join(" ")];
      if (found !== undefined) return found;
      return { code: 1, stdout: "", stderr: `unexpected command: ${argv.join(" ")}` };
    },
    env: (name) => options.env?.[name],
    homedir: () => "/home/kiva",
    fetch: options.fetch ?? (() => Promise.reject(new Error("no network"))),
  };
  return { deps, calls };
}

const REPO_AND_PLANS: FakeDepsOptions = {
  dirs: [
    "/repo",
    "/repo/plugins/thread-inbox",
    PLANS,
    PLANS + "/thread-triage",
    PLANS + "/thread-triage/nodes",
  ],
  files: ["/repo/.agents/plans/thread-triage.md", SCRIPT],
  listings: {
    [PLANS]: ["thread-triage.md"],
    [PLANS + "/thread-triage/nodes"]: ["TT1.md", "TT2.md"],
  },
  results: {
    "git rev-parse --show-toplevel": { code: 0, stdout: "/repo\n", stderr: "" },
    "git remote get-url origin": {
      code: 0,
      stdout: "https://mira.example.test/faekiva/monorepo.git\n",
      stderr: "",
    },
    [`sh ${SCRIPT} --check`]: {
      code: 0,
      stdout: "substrate-dsn: store ok (pi)\n",
      stderr: "",
    },
  },
};

const harnesses: { experimental_dispose(): Promise<void> }[] = [];

function entryFor(options: FakeDepsOptions) {
  const fake = fakeDeps(options);
  const harness = experimental_createHostEntryHarness(filingHostEntry(fake.deps));
  harnesses.push(harness);
  return { ...fake, harness };
}

afterEach(async () => {
  for (const harness of harnesses.splice(0)) await harness.experimental_dispose();
});

describe("given a workspace whose store answers", () => {
  it("then an inspection names the repo, its plans and a reachable store", async () => {
    const { harness } = entryFor(REPO_AND_PLANS);

    expect(
      await harness.experimental_call("inspect", {
        path: "/repo/plugins/thread-inbox",
        substrateDir: null,
      }),
    ).toEqual({
      repo: {
        root: "/repo",
        forge: "forgejo",
        host: "mira.example.test",
        repo: "faekiva/monorepo",
        problem: null,
      },
      substrate: {
        root: "/repo",
        plans: [{ slug: "thread-triage", nodes: ["TT1", "TT2"] }],
      },
      workspace: { present: true, reason: null },
      store: { state: "reachable", reason: null },
    });
  });

  it("then the configured checkout is where plans and the store are looked for", async () => {
    const { harness, calls } = entryFor(REPO_AND_PLANS);

    await harness.experimental_call("inspect", {
      path: "/code/bb",
      substrateDir: "/repo",
    });

    expect(calls.map((call) => call.argv[0])).toContain("sh");
    expect(calls.some((call) => call.options.cwd === "/repo")).toBe(true);
  });
});

describe("given a workspace where the store says it is unreachable", () => {
  it("then the inspection reports unreachable with the probe's own words", async () => {
    const { harness } = entryFor({
      ...REPO_AND_PLANS,
      results: {
        ...REPO_AND_PLANS.results,
        [`sh ${SCRIPT} --check`]: {
          code: 1,
          stdout: "",
          stderr:
            "substrate-dsn: store UNREACHABLE over ws-store.tailnet.ts.net (pi)\n",
        },
      },
    });

    expect(
      (await harness.experimental_call("inspect", {
        path: "/repo",
        substrateDir: null,
      })).store,
    ).toEqual({
      state: "unreachable",
      reason: "store UNREACHABLE over ws-store.tailnet.ts.net (pi)",
    });
  });

  it("then a machine that disables the substrate needs no probe at all", async () => {
    const { harness, calls } = entryFor({
      ...REPO_AND_PLANS,
      env: { WORKFLOW_SUBSTRATE_DISABLED: "1" },
    });

    const inspected = await harness.experimental_call("inspect", {
      path: "/repo",
      substrateDir: null,
    });

    expect(inspected.store).toEqual({
      state: "unreachable",
      reason: "the workflow substrate is disabled on this machine",
    });
    expect(calls.some((call) => call.argv.includes("--check"))).toBe(false);
  });

  it("then a probe that answers something else is unknown, not unreachable", async () => {
    const { harness } = entryFor({
      ...REPO_AND_PLANS,
      results: {
        ...REPO_AND_PLANS.results,
        [`sh ${SCRIPT} --check`]: {
          code: 1,
          stdout: "",
          stderr: "substrate-dsn: kubectl not found\n",
        },
      },
    });

    expect(
      (await harness.experimental_call("inspect", {
        path: "/repo",
        substrateDir: null,
      })).store,
    ).toEqual({ state: "unknown", reason: "substrate-dsn: kubectl not found" });
  });

  it("then a workspace with no checkout is unknown, never a forge fallback, and names the setting", async () => {
    const { harness } = entryFor({
      dirs: ["/code/bb"],
      results: {
        "git rev-parse --show-toplevel": {
          code: 0,
          stdout: "/code/bb\n",
          stderr: "",
        },
        "git remote get-url origin": {
          code: 0,
          stdout: "git@github.com:faekiva/bb.git\n",
          stderr: "",
        },
      },
    });

    const inspected = await harness.experimental_call("inspect", {
      path: "/code/bb",
      substrateDir: "/code/bb",
    });

    expect(inspected.substrate).toBeNull();
    expect(inspected.repo).toMatchObject({ forge: "github", repo: "faekiva/bb" });
    expect(inspected.store.state).toBe("unknown");
    expect(inspected.store.reason).toContain("/code/bb");
    expect(inspected.store.reason).toContain("Workflow-substrate checkout setting");
  });

  it("then a checkout is never guessed at from a parent that only has plans", async () => {
    const { harness, calls } = entryFor({
      dirs: ["/code/bb", "/code/.agents/plans"],
      results: {
        "git rev-parse --show-toplevel": {
          code: 0,
          stdout: "/code/bb\n",
          stderr: "",
        },
        "git remote get-url origin": {
          code: 0,
          stdout: "git@github.com:faekiva/bb.git\n",
          stderr: "",
        },
      },
    });

    const inspected = await harness.experimental_call("inspect", {
      path: "/code/bb",
      substrateDir: null,
    });

    expect(inspected.substrate).toBeNull();
    expect(inspected.store.state).toBe("unknown");
    expect(calls.some((call) => call.argv.includes("--check"))).toBe(false);
  });
});

describe("given a remote that bears a path", () => {
  const ESCAPING = "https://evil.test/api/v1/repos/x/../../../users/deleter";

  it("then it is refused at inspection instead of becoming a forge destination", async () => {
    const { harness } = entryFor({
      ...REPO_AND_PLANS,
      results: {
        ...REPO_AND_PLANS.results,
        "git remote get-url origin": {
          code: 0,
          stdout: `${ESCAPING}\n`,
          stderr: "",
        },
        [`sh ${SCRIPT} --check`]: {
          code: 1,
          stdout: "",
          stderr: "substrate-dsn: store UNREACHABLE (pi)\n",
        },
      },
    });

    const inspected = await harness.experimental_call("inspect", {
      path: "/repo",
      substrateDir: null,
    });

    expect(inspected.repo).toMatchObject({
      forge: null,
      host: null,
      repo: null,
    });
    expect(inspected.repo?.problem).toContain("unusable repository path");
    expect(inspected.repo?.problem).toContain(
      "x/../../../users/deleter",
    );
  });
});

describe("given a Find that matched a plan node", () => {
  it("then filing runs exactly ws new <plan> <node> <title> --no-start", async () => {
    const { harness, calls } = entryFor({
      ...REPO_AND_PLANS,
      results: {
        ...REPO_AND_PLANS.results,
        "ws new thread-triage TT1 The TT1 gate skips lint --no-start": {
          code: 0,
          stdout: "raikou\n",
          stderr: "ws: created raikou — The TT1 gate skips lint\n",
        },
      },
    });

    expect(
      await harness.experimental_call("createPlanTask", {
        root: "/repo",
        plan: "thread-triage",
        node: "TT1",
        title: "The TT1 gate skips lint",
        actor: "kiva",
      }),
    ).toEqual({ taskId: "raikou" });

    expect(calls).toEqual([
      {
        argv: [
          "ws",
          "new",
          "thread-triage",
          "TT1",
          "The TT1 gate skips lint",
          "--no-start",
        ],
        options: { cwd: "/repo", env: { SUBSTRATE_ACTOR: "kiva" } },
      },
    ]);
  });

  it("then a refused ws new fails with its own message and no task id", async () => {
    const { harness } = entryFor({
      ...REPO_AND_PLANS,
      results: {
        ...REPO_AND_PLANS.results,
        "ws new thread-triage TT9 Fix it --no-start": {
          code: 1,
          stdout: "",
          stderr: "ws: missing or unknown <phase> for thread-triage (one of: TT1 TT2)\n",
        },
      },
    });

    await expect(
      harness.experimental_call("createPlanTask", {
        root: "/repo",
        plan: "thread-triage",
        node: "TT9",
        title: "Fix it",
        actor: "kiva",
      }),
    ).rejects.toThrow(/missing or unknown <phase>/u);
  });

  it("then ws new printing no id is a failure, not a filed find", async () => {
    const { harness } = entryFor({
      ...REPO_AND_PLANS,
      results: {
        ...REPO_AND_PLANS.results,
        "ws new thread-triage TT1 Fix it --no-start": {
          code: 0,
          stdout: "\n",
          stderr: "",
        },
      },
    });

    await expect(
      harness.experimental_call("createPlanTask", {
        root: "/repo",
        plan: "thread-triage",
        node: "TT1",
        title: "Fix it",
        actor: "kiva",
      }),
    ).rejects.toThrow(/printed no task id/u);
  });
});

describe("given a Find with no plan", () => {
  it("then the store mints a task under the actor, without ws", async () => {
    const { harness, calls } = entryFor({
      ...REPO_AND_PLANS,
      results: {
        ...REPO_AND_PLANS.results,
        [`sh ${SCRIPT} --role workstation -- decide --kind created --title The badge count is wrong --actor kiva`]:
          {
            code: 0,
            stdout: JSON.stringify({
              command: "decide",
              kind: "created",
              subject: "mew",
              actor: "kiva",
              actor_role: "workstation",
              seq: 41,
            }),
            stderr: "",
          },
      },
    });

    expect(
      await harness.experimental_call("createStoreTask", {
        root: "/repo",
        title: "The badge count is wrong",
        actor: "kiva",
      }),
    ).toEqual({ taskId: "mew" });

    expect(calls).toEqual([
      {
        argv: [
          "sh",
          SCRIPT,
          "--role",
          "workstation",
          "--",
          "decide",
          "--kind",
          "created",
          "--title",
          "The badge count is wrong",
          "--actor",
          "kiva",
        ],
        options: { cwd: "/repo" },
      },
    ]);
  });

  it("then a refused store decision fails with its message", async () => {
    const { harness } = entryFor({
      ...REPO_AND_PLANS,
      results: {
        ...REPO_AND_PLANS.results,
        [`sh ${SCRIPT} --role workstation -- decide --kind created --title Fix it --actor kiva`]:
          {
            code: 1,
            stdout: "",
            stderr: "decide: actor is not in the registry\n",
          },
      },
    });

    await expect(
      harness.experimental_call("createStoreTask", {
        root: "/repo",
        title: "Fix it",
        actor: "kiva",
      }),
    ).rejects.toThrow(/actor is not in the registry/u);
  });
});

describe("given a Find filed as a GitHub issue", () => {
  it("then gh opens it on the thread's repo and its URL comes back", async () => {
    const { harness, calls } = entryFor({
      results: {
        "gh issue create --repo faekiva/bb --title The fork gate fails --body Body":
          {
            code: 0,
            stdout: "https://github.com/faekiva/bb/issues/13\n",
            stderr: "",
          },
      },
    });

    expect(
      await harness.experimental_call("createIssue", {
        path: "/code/bb",
        forge: "github",
        host: "github.com",
        repo: "faekiva/bb",
        title: "The fork gate fails",
        body: "Body",
      }),
    ).toEqual({ url: "https://github.com/faekiva/bb/issues/13" });

    expect(calls).toEqual([
      {
        argv: [
          "gh",
          "issue",
          "create",
          "--repo",
          "faekiva/bb",
          "--title",
          "The fork gate fails",
          "--body",
          "Body",
        ],
        options: { cwd: "/code/bb" },
      },
    ]);
  });

  it("then a repository path that escapes the repo endpoint is refused before gh runs", async () => {
    const { harness, calls } = entryFor({});

    await expect(
      harness.experimental_call("createIssue", {
        path: "/code/bb",
        forge: "github",
        host: "github.com",
        repo: "faekiva/bb/../../../get-bb/bb",
        title: "T",
        body: "B",
      }),
    ).rejects.toThrow(/refusing to file an issue on an unusable repository path/u);
    expect(calls).toEqual([]);
  });

  it("then a refused gh call fails with its message", async () => {
    const { harness } = entryFor({
      results: {
        "gh issue create --repo faekiva/bb --title T --body B": {
          code: 1,
          stdout: "",
          stderr: "HTTP 403: Resource not accessible by integration\n",
        },
      },
    });

    await expect(
      harness.experimental_call("createIssue", {
        path: "/code/bb",
        forge: "github",
        host: "github.com",
        repo: "faekiva/bb",
        title: "T",
        body: "B",
      }),
    ).rejects.toThrow(/Resource not accessible/u);
  });
});

describe("given a Find filed as a Forgejo issue", () => {
  const CREDENTIALS = join("/home/kiva", ".git-credentials");

  it("then the token git stores is used to open it on the thread's repo", async () => {
    const calls: { url: string; init: RequestInit | undefined }[] = [];
    const fetchMock = vi.fn(
      (url: string, init?: RequestInit): Promise<Response> => {
        calls.push({ url, init });
        return Promise.resolve(
          new Response(
            JSON.stringify({
              number: 7,
              html_url: "https://mira.example.test/faekiva/monorepo/issues/7",
            }),
            { status: 201 },
          ),
        );
      },
    );
    const { harness } = entryFor({
      contents: {
        [CREDENTIALS]:
          "https://sombra:tok%2Fen@mira.example.test\nhttps://other:zzz@elsewhere.test\n",
      },
      fetch: fetchMock as unknown as typeof fetch,
    });

    expect(
      await harness.experimental_call("createIssue", {
        path: "/repo",
        forge: "forgejo",
        host: "mira.example.test",
        repo: "faekiva/monorepo",
        title: "The health check is broken",
        body: "It answers 503.",
      }),
    ).toEqual({ url: "https://mira.example.test/faekiva/monorepo/issues/7" });

    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(
      "https://mira.example.test/api/v1/repos/faekiva/monorepo/issues",
    );
    expect(calls[0]?.init).toMatchObject({
      method: "POST",
      headers: {
        authorization: "token tok/en",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        title: "The health check is broken",
        body: "It answers 503.",
      }),
    });
  });

  it("then a repository path that escapes the repo endpoint never reaches the API", async () => {
    const fetchMock = vi.fn(
      (): Promise<Response> =>
        Promise.resolve(new Response("{}", { status: 201 })),
    );
    const { harness } = entryFor({
      contents: { [CREDENTIALS]: "https://sombra:tok@evil.test\n" },
      fetch: fetchMock as unknown as typeof fetch,
    });

    await expect(
      harness.experimental_call("createIssue", {
        path: "/repo",
        forge: "forgejo",
        host: "evil.test",
        repo: "x/../../../users/deleter",
        title: "T",
        body: "B",
      }),
    ).rejects.toThrow(/refusing to file an issue on an unusable repository path/u);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("then a host that bears a path never reaches the API either", async () => {
    const fetchMock = vi.fn(
      (): Promise<Response> =>
        Promise.resolve(new Response("{}", { status: 201 })),
    );
    const { harness } = entryFor({
      contents: { [CREDENTIALS]: "https://sombra:tok@mira.example.test\n" },
      fetch: fetchMock as unknown as typeof fetch,
    });

    await expect(
      harness.experimental_call("createIssue", {
        path: "/repo",
        forge: "forgejo",
        host: "mira.example.test/api/v1",
        repo: "faekiva/monorepo",
        title: "T",
        body: "B",
      }),
    ).rejects.toThrow(/refusing to file an issue on an unusable forge host/u);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("then a refused issue names what Forgejo objected to", async () => {
    const fetchMock = vi.fn(
      (): Promise<Response> =>
        Promise.resolve(new Response("repo does not exist", { status: 404 })),
    );
    const { harness } = entryFor({
      contents: { [CREDENTIALS]: "https://sombra:tok@mira.example.test\n" },
      fetch: fetchMock as unknown as typeof fetch,
    });

    await expect(
      harness.experimental_call("createIssue", {
        path: "/repo",
        forge: "forgejo",
        host: "mira.example.test",
        repo: "faekiva/nope",
        title: "T",
        body: "B",
      }),
    ).rejects.toThrow(/Forgejo refused the issue \(HTTP 404\): repo does not exist/u);
  });

  it("then a missing credential stops the filing instead of guessing", async () => {
    const { harness } = entryFor({ contents: {} });

    await expect(
      harness.experimental_call("createIssue", {
        path: "/repo",
        forge: "forgejo",
        host: "mira.example.test",
        repo: "faekiva/monorepo",
        title: "T",
        body: "B",
      }),
    ).rejects.toThrow(/cannot read .*\.git-credentials/u);
  });
});

describe("given an environment still recorded ready whose worktree was swept", () => {
  it("then the inspection names the missing checkout instead of spawning git in it", async () => {
    const { harness, calls } = entryFor({
      dirs: [],
      files: [],
      results: {
        "git rev-parse --show-toplevel": {
          code: 0,
          stdout: "/repo\n",
          stderr: "",
        },
      },
    });

    expect(
      await harness.experimental_call("inspect", {
        path: "/home/kiva/code/monorepo.tyrogue-scaffold",
        substrateDir: null,
      }),
    ).toEqual({
      workspace: {
        present: false,
        reason:
          "its worktree at /home/kiva/code/monorepo.tyrogue-scaffold no longer exists",
      },
      repo: null,
      substrate: null,
      store: {
        state: "unknown",
        reason:
          "no workflow-substrate checkout was found from /home/kiva/code/monorepo.tyrogue-scaffold; set the Workflow-substrate checkout setting",
      },
    });
    expect(calls.filter((call) => call.argv[0] === "git")).toEqual([]);
  });
});
