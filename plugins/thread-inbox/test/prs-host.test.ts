import { join } from "node:path";
import { experimental_createHostEntryHarness } from "@get-bb/plugin-sdk/testing/host";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  type CommandOptions,
  type CommandResult,
  type FilingHostDeps,
} from "../src/filing/host/entry.js";
import type { FilingFs } from "../src/filing/host/plan-files.js";
import { prHostEntry } from "../src/prs/host/entry.js";
import { prObservationSchema } from "../src/prs/types.js";

const CREDENTIALS = join("/home/kiva", ".git-credentials");
const TOKEN = "s3cr3t-token";

interface FakeOptions {
  env?: Record<string, string>;
  contents?: Record<string, string>;
  results?: Record<string, CommandResult>;
  fetch?: typeof fetch;
  swept?: readonly string[];
  throws?: readonly string[];
}

interface Recorded {
  argv: readonly string[];
  options: CommandOptions;
}

function fakeDeps(options: FakeOptions = {}) {
  const calls: Recorded[] = [];
  const contents = options.contents ?? {};
  const results = options.results ?? {};
  const swept = options.swept ?? [];
  const fs: FilingFs = {
    exists: async (path) => !swept.includes(path),
    isDirectory: async (path) => !swept.includes(path),
    readdir: async (path) => {
      throw new Error(`no such directory ${path}`);
    },
    readFile: async (path) => {
      const found = contents[path];
      if (found === undefined) throw new Error(`no such file ${path}`);
      return found;
    },
  };
  const throws = options.throws ?? [];
  const deps: FilingHostDeps = {
    fs,
    run: async (argv, runOptions) => {
      calls.push({ argv: [...argv], options: runOptions });
      if (throws.includes(argv[0] ?? "")) {
        throw new Error(`spawn ${argv[0] ?? ""} ENOENT`);
      }
      return (
        results[argv.join(" ")] ?? {
          code: 1,
          stdout: "",
          stderr: `unexpected command: ${argv.join(" ")}`,
        }
      );
    },
    env: (name) => options.env?.[name],
    homedir: () => "/home/kiva",
    fetch: options.fetch ?? (() => Promise.reject(new Error("no network"))),
  };
  return { deps, calls };
}

const harnesses: { experimental_dispose(): Promise<void> }[] = [];

function entryFor(options: FakeOptions) {
  const fake = fakeDeps(options);
  const harness = experimental_createHostEntryHarness(prHostEntry(fake.deps));
  harnesses.push(harness);
  return { ...fake, harness };
}

afterEach(async () => {
  for (const harness of harnesses.splice(0))
    await harness.experimental_dispose();
});

function forgejoRepo(
  remote = "https://mira.example.test/faekiva/monorepo.git",
) {
  return {
    "git rev-parse --show-toplevel": {
      code: 0,
      stdout: "/repo\n",
      stderr: "",
    },
    "git remote get-url origin": { code: 0, stdout: `${remote}\n`, stderr: "" },
  } satisfies Record<string, CommandResult>;
}

interface Call {
  readonly url: string;
  readonly init: RequestInit | undefined;
}

function forgejoFetch(routes: Record<string, () => Response>, calls: Call[]) {
  return vi.fn((url: string, init?: RequestInit): Promise<Response> => {
    calls.push({ url, init });
    for (const [match, reply] of Object.entries(routes)) {
      if (url.includes(match)) return Promise.resolve(reply());
    }
    return Promise.reject(new Error(`no fake route for ${url}`));
  }) as unknown as typeof fetch;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const PULLS = "/api/v1/repos/faekiva/monorepo/pulls?state=all";

function pull(overrides: Record<string, unknown> = {}) {
  return {
    number: 12,
    html_url: "https://mira.example.test/faekiva/monorepo/pulls/12",
    title: "Add the PRs tab",
    state: "open",
    merged: false,
    draft: false,
    mergeable: true,
    head: { ref: "bb/entei", sha: "abc123" },
    base: { ref: "main" },
    ...overrides,
  };
}

describe("given a thread's branch with an open Forgejo pull request", () => {
  it("then the forge's checks, review and mergeability are read from the branch's own PR", async () => {
    const calls: Call[] = [];
    const { harness } = entryFor({
      contents: {
        [CREDENTIALS]: `https://kiva:${TOKEN}@mira.example.test\n`,
      },
      results: forgejoRepo(),
      fetch: forgejoFetch(
        {
          [PULLS]: () => json([pull()]),
          "/commits/abc123/status": () =>
            json({
              state: "failure",
              statuses: [
                {
                  context: "lint",
                  status: "failure",
                  description: "eslint found 2 errors",
                  target_url: "https://ci.example.test/lint",
                },
                { context: "unit", status: "success" },
              ],
            }),
          "/pulls/12/reviews": () =>
            json([{ state: "APPROVED", user: { login: "kiva" } }]),
        },
        calls,
      ),
    });

    const output = await harness.experimental_call("observePullRequests", {
      targets: [{ path: "/repo/plugins/thread-inbox", branch: "bb/entei" }],
    });

    expect(prObservationSchema.parse(output.results[0].pr)).toMatchObject({
      forge: "forgejo",
      host: "mira.example.test",
      repo: "faekiva/monorepo",
      number: 12,
      url: "https://mira.example.test/faekiva/monorepo/pulls/12",
      branch: "bb/entei",
      baseBranch: "main",
      mergeability: "mergeable",
      review: "approved",
      checks: {
        total: 2,
        passing: 1,
        failing: [
          {
            name: "lint",
            url: "https://ci.example.test/lint",
            summary: "eslint found 2 errors",
          },
        ],
        pending: [],
      },
    });
    expect(output.results[0].problem).toBeNull();
    expect(calls.map((call) => call.url)).toEqual([
      "https://mira.example.test/api/v1/repos/faekiva/monorepo/pulls?state=all&sort=recentupdate&limit=50",
      "https://mira.example.test/api/v1/repos/faekiva/monorepo/commits/abc123/status",
      "https://mira.example.test/api/v1/repos/faekiva/monorepo/pulls/12/reviews",
    ]);
    expect(calls[0]?.init?.headers).toMatchObject({
      authorization: `token ${TOKEN}`,
    });
  });

  it("then two branches of one repository share a single pull request listing", async () => {
    const calls: Call[] = [];
    const { harness } = entryFor({
      contents: {
        [CREDENTIALS]: `https://kiva:${TOKEN}@mira.example.test\n`,
      },
      results: forgejoRepo(),
      fetch: forgejoFetch(
        {
          [PULLS]: () =>
            json([
              pull(),
              pull({
                number: 13,
                html_url: "https://mira.example.test/p/13",
                head: { ref: "bb/other", sha: "def" },
              }),
            ]),
          "/commits/": () => json({ state: "success", statuses: [] }),
          "/reviews": () => json([]),
        },
        calls,
      ),
    });

    const output = await harness.experimental_call("observePullRequests", {
      targets: [
        { path: "/repo/a", branch: "bb/entei" },
        { path: "/repo/b", branch: "bb/other" },
      ],
    });

    expect(output.results.map((result) => result.pr?.number)).toEqual([12, 13]);
    expect(
      calls.filter((call) => call.url.includes("/pulls?state=all")),
    ).toHaveLength(1);
  });

  it("then a branch with no pull request reads as no pull request, not an error", async () => {
    const { harness } = entryFor({
      contents: {
        [CREDENTIALS]: `https://kiva:${TOKEN}@mira.example.test\n`,
      },
      results: forgejoRepo(),
      fetch: forgejoFetch({ [PULLS]: () => json([pull()]) }, []),
    });

    const output = await harness.experimental_call("observePullRequests", {
      targets: [{ path: "/repo", branch: "bb/no-pr-yet" }],
    });

    expect(output.results[0]).toMatchObject({ pr: null, problem: null });
  });

  it("then an unreachable forge says why instead of failing the whole refresh", async () => {
    const { harness } = entryFor({
      contents: {
        [CREDENTIALS]: `https://kiva:${TOKEN}@mira.example.test\n`,
      },
      results: forgejoRepo(),
      fetch: forgejoFetch(
        { [PULLS]: () => json({ message: "down" }, 503) },
        [],
      ),
    });

    const output = await harness.experimental_call("observePullRequests", {
      targets: [{ path: "/repo", branch: "bb/entei" }],
    });

    expect(output.results[0].pr).toBeNull();
    expect(output.results[0].problem).toContain("HTTP 503");
  });
});

describe("given a merged Forgejo pull request", () => {
  it("then only its state is read, with no check or review calls", async () => {
    const calls: Call[] = [];
    const { harness } = entryFor({
      contents: {
        [CREDENTIALS]: `https://kiva:${TOKEN}@mira.example.test\n`,
      },
      results: forgejoRepo(),
      fetch: forgejoFetch(
        {
          [PULLS]: () =>
            json([pull({ state: "closed", merged: true, mergeable: false })]),
        },
        calls,
      ),
    });

    const output = await harness.experimental_call("observePullRequests", {
      targets: [{ path: "/repo", branch: "bb/entei" }],
    });

    expect(output.results[0].pr).toMatchObject({ state: "merged" });
    expect(calls).toHaveLength(1);
  });
});

describe("given a GitHub thread branch", () => {
  const GH_LIST = [
    "gh",
    "pr",
    "list",
    "--repo",
    "faekiva/bb",
    "--head",
    "bb/entei",
    "--state",
    "all",
    "--limit",
    "20",
    "--json",
    "number,title,state,url,isDraft,headRefName,baseRefName,mergeable,mergeStateStatus,reviewDecision,statusCheckRollup",
  ].join(" ");

  it("then gh's view of the same branch becomes the same observation shape", async () => {
    const { harness, calls } = entryFor({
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
        [GH_LIST]: {
          code: 0,
          stdout: JSON.stringify([
            {
              number: 21,
              title: "Thread inbox PRs",
              state: "OPEN",
              url: "https://github.com/faekiva/bb/pull/21",
              isDraft: false,
              headRefName: "bb/entei",
              baseRefName: "main",
              mergeable: "CONFLICTING",
              mergeStateStatus: "DIRTY",
              reviewDecision: "CHANGES_REQUESTED",
              statusCheckRollup: [
                { name: "lint", status: "COMPLETED", conclusion: "SUCCESS" },
                { name: "unit", status: "COMPLETED", conclusion: "FAILURE" },
                { name: "e2e", status: "IN_PROGRESS", conclusion: null },
              ],
            },
          ]),
          stderr: "",
        },
      },
    });

    const output = await harness.experimental_call("observePullRequests", {
      targets: [{ path: "/code/bb", branch: "bb/entei" }],
    });

    expect(prObservationSchema.parse(output.results[0].pr)).toMatchObject({
      forge: "github",
      host: "github.com",
      repo: "faekiva/bb",
      number: 21,
      state: "open",
      mergeability: "conflicting",
      mergeState: "dirty",
      review: "changes-requested",
      checks: {
        total: 3,
        passing: 1,
        failing: [{ name: "unit" }],
        pending: [{ name: "e2e" }],
      },
    });
    expect(calls.map((call) => call.argv)).toEqual([
      ["git", "rev-parse", "--show-toplevel"],
      ["git", "remote", "get-url", "origin"],
      GH_LIST.split(" "),
    ]);
    expect(calls.at(-1)?.options).toEqual({ cwd: "/code/bb" });
  });

  it("then a worktree swept before gh runs reads as gone, never as a spawn error", async () => {
    const { harness } = entryFor({
      results: {
        "git rev-parse --show-toplevel": {
          code: 0,
          stdout: "/repo\n",
          stderr: "",
        },
        "git remote get-url origin": {
          code: 0,
          stdout: "git@github.com:faekiva/bb.git\n",
          stderr: "",
        },
      },
      swept: ["/repo"],
      throws: ["gh"],
    });

    const output = await harness.experimental_call("observePullRequests", {
      targets: [{ path: "/repo/wt", branch: "bb/entei" }],
    });

    expect(output.results[0].pr).toBeNull();
    expect(output.results[0].problem).toContain(
      "its worktree at /repo no longer exists",
    );
    expect(JSON.stringify(output)).not.toContain("ENOENT");
  });

  it("then one swept worktree does not stop another repo's pull request", async () => {
    const { harness } = entryFor({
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
        [GH_LIST]: {
          code: 0,
          stdout: JSON.stringify([
            {
              number: 21,
              title: "Thread inbox PRs",
              state: "OPEN",
              url: "https://github.com/faekiva/bb/pull/21",
              isDraft: false,
              headRefName: "bb/entei",
              baseRefName: "main",
              mergeable: "MERGEABLE",
              mergeStateStatus: "CLEAN",
              reviewDecision: "APPROVED",
              statusCheckRollup: [],
            },
          ]),
          stderr: "",
        },
      },
      swept: ["/repo/gone"],
    });

    const output = await harness.experimental_call("observePullRequests", {
      targets: [
        { path: "/repo/gone", branch: "bb/swept" },
        { path: "/code/bb", branch: "bb/entei" },
      ],
    });

    expect(output.results).toHaveLength(2);
    expect(output.results[0]).toMatchObject({
      pr: null,
      problem: "its worktree at /repo/gone no longer exists",
    });
    expect(output.results[1]?.pr?.number).toBe(21);
    expect(output.results[1]?.problem).toBeNull();
  });

  it.each([
    { status: "BLOCKED", expected: "blocked" },
    { status: "BEHIND", expected: "behind" },
    { status: "UNSTABLE", expected: "unstable" },
    { status: "HAS_HOOKS", expected: "has-hooks" },
    { status: "CLEAN", expected: "clean" },
    { status: "SOMETHING_NEW", expected: "unknown" },
  ])(
    "then a merge state of $status is kept as $expected instead of being dropped",
    async ({ status, expected }) => {
      const { harness } = entryFor({
        results: {
          "git rev-parse --show-toplevel": {
            code: 0,
            stdout: "/code/bb\n",
            stderr: "",
          },
          "git remote get-url origin": {
            code: 0,
            stdout: "https://github.com/faekiva/bb.git\n",
            stderr: "",
          },
          [GH_LIST]: {
            code: 0,
            stdout: JSON.stringify([
              {
                number: 21,
                title: "Thread inbox PRs",
                state: "OPEN",
                url: "https://github.com/faekiva/bb/pull/21",
                isDraft: false,
                headRefName: "bb/entei",
                baseRefName: "main",
                mergeable: "MERGEABLE",
                mergeStateStatus: status,
                reviewDecision: "APPROVED",
                statusCheckRollup: [
                  { name: "lint", status: "COMPLETED", conclusion: "SUCCESS" },
                ],
              },
            ]),
            stderr: "",
          },
        },
      });

      const output = await harness.experimental_call("observePullRequests", {
        targets: [{ path: "/code/bb", branch: "bb/entei" }],
      });

      expect(prObservationSchema.parse(output.results[0].pr)).toMatchObject({
        mergeState: expected,
        mergeability: "mergeable",
        review: "approved",
      });
    },
  );

  it("then a branch gh knows no pull request for is not an error", async () => {
    const { harness } = entryFor({
      results: {
        "git rev-parse --show-toplevel": {
          code: 0,
          stdout: "/code/bb\n",
          stderr: "",
        },
        "git remote get-url origin": {
          code: 0,
          stdout: "https://github.com/faekiva/bb.git\n",
          stderr: "",
        },
        [GH_LIST]: { code: 0, stdout: "[]\n", stderr: "" },
      },
    });

    const output = await harness.experimental_call("observePullRequests", {
      targets: [{ path: "/code/bb", branch: "bb/entei" }],
    });

    expect(output.results[0]).toMatchObject({ pr: null, problem: null });
  });
});

describe("given a branch or remote that cannot be used safely", () => {
  it("then a branch name that would be read as an option is refused before git runs", async () => {
    const { harness, calls } = entryFor({});

    const output = await harness.experimental_call("observePullRequests", {
      targets: [{ path: "/repo", branch: "--upload-pack=evil" }],
    });

    expect(output.results[0]).toMatchObject({ pr: null });
    expect(output.results[0].problem).toContain("unusable branch name");
    expect(calls).toEqual([]);
  });

  it("then an origin remote naming more than owner/repo is refused before the forge runs", async () => {
    const calls: Call[] = [];
    const { harness } = entryFor({
      contents: {
        [CREDENTIALS]: `https://kiva:${TOKEN}@mira.example.test\n`,
      },
      results: forgejoRepo(
        "https://mira.example.test/faekiva/monorepo/../../elsewhere.git",
      ),
      fetch: forgejoFetch({}, calls),
    });

    const output = await harness.experimental_call("observePullRequests", {
      targets: [{ path: "/repo", branch: "bb/entei" }],
    });

    expect(output.results[0].problem).toContain("unusable repository path");
    expect(calls).toEqual([]);
  });

  it("then a checkout that is not a repository reads as a problem on that thread only", async () => {
    const { harness } = entryFor({
      results: {
        "git rev-parse --show-toplevel": {
          code: 128,
          stdout: "",
          stderr: "fatal: not a git repository\n",
        },
      },
    });

    const output = await harness.experimental_call("observePullRequests", {
      targets: [{ path: "/tmp/plain", branch: "bb/entei" }],
    });

    expect(output.results[0].problem).toContain("not a git repository");
  });

  it("then a swept worktree reads as gone and the other targets still come back", async () => {
    const { harness } = entryFor({
      results: forgejoRepo(),
      swept: ["/repo/gone"],
      contents: {
        [CREDENTIALS]: `https://kiva:${TOKEN}@mira.example.test\n`,
      },
      fetch: forgejoFetch(
        {
          [PULLS]: () =>
            json([
              pull({ head: { ref: "bb/entei", sha: "abc123" } }),
              pull({
                number: 13,
                html_url: "https://mira.example.test/p/13",
                head: { ref: "bb/other", sha: "def" },
              }),
            ]),
          "/commits/": () => json({ state: "success", statuses: [] }),
          "/reviews": () => json([]),
        },
        [],
      ),
    });

    const output = await harness.experimental_call("observePullRequests", {
      targets: [
        { path: "/repo/gone", branch: "bb/swept" },
        { path: "/repo/a", branch: "bb/entei" },
        { path: "/repo/b", branch: "bb/other" },
      ],
    });

    expect(output.results).toHaveLength(3);
    expect(output.results[0]).toMatchObject({
      pr: null,
      problem: "its worktree at /repo/gone no longer exists",
    });
    expect(output.results.slice(1).map((result) => result.pr?.number)).toEqual([
      12, 13,
    ]);
    expect(output.results[1]?.problem).toBeNull();
    expect(output.results[2]?.problem).toBeNull();
  });
});

describe("given a reused Forgejo branch whose older pull request merged", () => {
  it("then the stored number is read directly instead of being masked by the newer PR", async () => {
    const calls: Call[] = [];
    const { harness } = entryFor({
      contents: {
        [CREDENTIALS]: `https://kiva:${TOKEN}@mira.example.test\n`,
      },
      results: forgejoRepo(),
      fetch: forgejoFetch(
        {
          [PULLS]: () =>
            json([
              pull({
                number: 13,
                html_url: "https://mira.example.test/faekiva/monorepo/pulls/13",
                title: "Newer PR on the reused branch",
                head: { ref: "feature/reused", sha: "def456" },
              }),
            ]),
          "/pulls/12": () =>
            json(
              pull({
                state: "closed",
                merged: true,
                mergeable: false,
                head: { ref: "feature/reused" },
              }),
            ),
          "/commits/": () => json({ state: "success", statuses: [] }),
          "/reviews": () => json([]),
        },
        calls,
      ),
    });

    const output = await harness.experimental_call("observePullRequests", {
      targets: [
        { path: "/repo", branch: "feature/reused" },
        { path: "/repo", branch: "feature/reused", number: 12 },
      ],
    });

    expect(output.results[0]).toMatchObject({
      branch: "feature/reused",
      number: null,
      pr: { number: 13, state: "open" },
      problem: null,
    });
    expect(output.results[1]).toMatchObject({
      branch: "feature/reused",
      number: 12,
      pr: { number: 12, state: "merged", branch: "feature/reused" },
      problem: null,
    });
    expect(calls.map((call) => call.url)).toContain(
      "https://mira.example.test/api/v1/repos/faekiva/monorepo/pulls/12",
    );
  });

  it("then a number Forgejo answers 404 for reads as no pull request", async () => {
    const { harness } = entryFor({
      contents: {
        [CREDENTIALS]: `https://kiva:${TOKEN}@mira.example.test\n`,
      },
      results: forgejoRepo(),
      fetch: forgejoFetch(
        {
          "/pulls/12": () => json({ message: "not found" }, 404),
        },
        [],
      ),
    });

    const output = await harness.experimental_call("observePullRequests", {
      targets: [{ path: "/repo", branch: "feature/reused", number: 12 }],
    });

    expect(output.results[0]).toMatchObject({
      number: 12,
      pr: null,
      problem: null,
    });
  });
});

describe("given a reused GitHub branch whose older pull request merged", () => {
  const GH_VIEW_12 = [
    "gh",
    "pr",
    "view",
    "12",
    "--repo",
    "faekiva/bb",
    "--json",
    "number,title,state,url,isDraft,headRefName,baseRefName,mergeable,mergeStateStatus,reviewDecision,statusCheckRollup",
  ].join(" ");
  const GH_LIST = [
    "gh",
    "pr",
    "list",
    "--repo",
    "faekiva/bb",
    "--head",
    "feature/reused",
    "--state",
    "all",
    "--limit",
    "20",
    "--json",
    "number,title,state,url,isDraft,headRefName,baseRefName,mergeable,mergeStateStatus,reviewDecision,statusCheckRollup",
  ].join(" ");

  it("then gh is asked for the stored number itself, not only the branch", async () => {
    const { harness, calls } = entryFor({
      results: {
        "git rev-parse --show-toplevel": {
          code: 0,
          stdout: "/code/bb\n",
          stderr: "",
        },
        "git remote get-url origin": {
          code: 0,
          stdout: "https://github.com/faekiva/bb.git\n",
          stderr: "",
        },
        [GH_LIST]: {
          code: 0,
          stdout: JSON.stringify([
            {
              number: 13,
              title: "Newer PR",
              state: "OPEN",
              url: "https://github.com/faekiva/bb/pull/13",
              isDraft: false,
              headRefName: "feature/reused",
              baseRefName: "main",
              mergeable: "MERGEABLE",
              mergeStateStatus: "CLEAN",
              reviewDecision: null,
              statusCheckRollup: [],
            },
          ]),
          stderr: "",
        },
        [GH_VIEW_12]: {
          code: 0,
          stdout: JSON.stringify({
            number: 12,
            title: "Old PR",
            state: "MERGED",
            url: "https://github.com/faekiva/bb/pull/12",
            isDraft: false,
            headRefName: "feature/reused",
            baseRefName: "main",
            mergeable: "UNKNOWN",
            mergeStateStatus: "UNKNOWN",
            reviewDecision: null,
            statusCheckRollup: [],
          }),
          stderr: "",
        },
      },
    });

    const output = await harness.experimental_call("observePullRequests", {
      targets: [
        { path: "/code/bb", branch: "feature/reused" },
        { path: "/code/bb", branch: "feature/reused", number: 12 },
      ],
    });

    expect(output.results[0]).toMatchObject({
      number: null,
      pr: { number: 13, state: "open" },
    });
    expect(output.results[1]).toMatchObject({
      number: 12,
      pr: { number: 12, state: "merged", branch: "feature/reused" },
    });
    expect(calls.map((call) => call.argv)).toEqual([
      ["git", "rev-parse", "--show-toplevel"],
      ["git", "remote", "get-url", "origin"],
      ["git", "rev-parse", "--show-toplevel"],
      ["git", "remote", "get-url", "origin"],
      GH_LIST.split(" "),
      GH_VIEW_12.split(" "),
    ]);
  });

  it("then a number gh cannot resolve reads as no pull request", async () => {
    const { harness } = entryFor({
      results: {
        "git rev-parse --show-toplevel": {
          code: 0,
          stdout: "/code/bb\n",
          stderr: "",
        },
        "git remote get-url origin": {
          code: 0,
          stdout: "https://github.com/faekiva/bb.git\n",
          stderr: "",
        },
        [GH_VIEW_12]: {
          code: 1,
          stdout: "",
          stderr:
            "GraphQL: Could not resolve to a PullRequest with the number of 12.\n",
        },
      },
    });

    const output = await harness.experimental_call("observePullRequests", {
      targets: [{ path: "/code/bb", branch: "feature/reused", number: 12 }],
    });

    expect(output.results[0]).toMatchObject({
      number: 12,
      pr: null,
      problem: null,
    });
  });
});
