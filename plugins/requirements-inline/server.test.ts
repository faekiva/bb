import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { describe, expect, it, vi } from "vitest";
import plugin from "./server.js";

const THREAD_ID = "thr-1";
const ENVIRONMENT_ID = "env-1";
const ROOT_PATH = "/work/env-1";

type EventRow = Awaited<
  ReturnType<BbPluginApi["sdk"]["threads"]["events"]["list"]>
>[number];
type EventItem = Extract<EventRow, { type: "item/started" }>["data"]["item"];
type ReadResult = Awaited<ReturnType<BbPluginApi["sdk"]["files"]["read"]>>;
type WriteResult = Awaited<ReturnType<BbPluginApi["sdk"]["files"]["write"]>>;

interface EventReadArgs {
  afterSeq?: number | string;
  beforeSeq?: number | string;
  order?: "asc" | "desc";
  limit?: number | string;
}

function itemEvent(seq: number, createdAt: number, item: EventItem): EventRow {
  return {
    id: `evt-${seq}`,
    scope: { kind: "thread" },
    threadId: THREAD_ID,
    seq,
    createdAt,
    type: "item/started",
    data: { providerThreadId: "pi_1", item },
  };
}

function readTool(seq: number, createdAt: number, path: string): EventRow {
  return itemEvent(seq, createdAt, {
    type: "toolCall",
    id: `call-${seq}`,
    tool: "read",
    arguments: { path },
    status: "completed",
  });
}

function editTool(seq: number, createdAt: number, path: string): EventRow {
  return itemEvent(seq, createdAt, {
    type: "fileChange",
    id: `change-${seq}`,
    changes: [{ path, kind: "update" }],
    status: "completed",
    approvalStatus: null,
  });
}

function selectEvents(
  events: readonly EventRow[],
  args: EventReadArgs,
): EventRow[] {
  const after = args.afterSeq === undefined ? null : Number(args.afterSeq);
  const before = args.beforeSeq === undefined ? null : Number(args.beforeSeq);
  const matching = events.filter(
    (event) =>
      (after === null || event.seq > after) &&
      (before === null || event.seq < before),
  );
  const ordered = args.order === "desc" ? [...matching].reverse() : matching;
  return ordered.slice(0, Number(args.limit ?? "100"));
}

function shaFor(path: string, content: string): string {
  return `sha-${path}:${content.length}`;
}

function readResult(
  path: string,
  content: string,
  modifiedAtMs?: number,
): ReadResult {
  return {
    path,
    content,
    contentEncoding: "utf8",
    sizeBytes: content.length,
    sha256: shaFor(path, content),
    ...(modifiedAtMs === undefined ? {} : { modifiedAtMs }),
  };
}

function bashTool(
  seq: number,
  createdAt: number,
  command: string,
  cwd: string,
): EventRow {
  return itemEvent(seq, createdAt, {
    type: "commandExecution",
    id: `bash-${seq}`,
    command,
    cwd,
    status: "completed",
    approvalStatus: null,
  });
}

function environment(path: string | null) {
  return {
    id: ENVIRONMENT_ID,
    name: null,
    projectId: "proj-1",
    hostId: "host-1",
    path,
    isGitRepo: true,
    isWorktree: true,
    branchName: "bb/work",
    baseBranch: null,
    defaultBranch: "main",
    mergeBaseBranch: null,
    status: "ready",
    environmentProviderId: "git-worktree",
    lifecycle: { phase: "active", retireAt: null, teardown: null },
    hostLifecycle: "active",
    environmentProviderSelection: null,
    environmentProviderInstanceKey: null,
    managed: true,
    heldBy: null,
    statusMessage: null,
    workspaceProvisionType: "worktree",
  } as unknown as Awaited<
    ReturnType<BbPluginApi["sdk"]["environments"]["get"]>
  >;
}

function setup(options: {
  events?: readonly EventRow[];
  environmentPath?: string | null;
  files?: Record<string, string>;
  mtimes?: Record<string, number>;
  write?: (input: { expectedSha256?: string | null }) => WriteResult;
  discovered?: readonly string[];
}) {
  const events = [...(options.events ?? [])];
  const files = options.files ?? {};
  const eventReads: EventReadArgs[] = [];
  const discoveries: string[] = [];
  const writes: Array<{
    path: string;
    rootPath?: string;
    hostId?: string;
    content: string;
    expectedSha256?: string | null;
  }> = [];
  const fake = createFakePluginHost({
    pluginId: "requirements-inline",
    sdk: {
      environments: {
        get: async () =>
          environment(
            options.environmentPath === undefined
              ? ROOT_PATH
              : options.environmentPath,
          ),
      },
      threads: {
        get: async () =>
          ({ environmentId: ENVIRONMENT_ID }) as unknown as Awaited<
            ReturnType<BbPluginApi["sdk"]["threads"]["get"]>
          >,
        events: {
          list: async (args: { threadId: string } & EventReadArgs) => {
            eventReads.push(args);
            return selectEvents(events, args);
          },
        },
      },
      files: {
        read: async ({ path }: { path: string }) => {
          const content = files[path];
          if (content === undefined) throw new Error(`no such file: ${path}`);
          return readResult(path, content, options.mtimes?.[path]);
        },
        listPaths: async () => {
          discoveries.push(ROOT_PATH);
          return {
            paths: (options.discovered ?? []).map((path) => ({
              path,
              name: path.split("/").at(-1) ?? path,
              kind: "file" as const,
            })),
            truncated: false,
          };
        },
        write: async (input: {
          path: string;
          rootPath?: string;
          hostId?: string;
          content: string;
          expectedSha256?: string | null;
        }) => {
          writes.push(input);
          if (options.write !== undefined) return options.write(input);
          files[input.path] = input.content;
          return {
            outcome: "written" as const,
            sha256: shaFor(input.path, input.content),
            sizeBytes: input.content.length,
          };
        },
      },
    },
  });
  plugin(fake.bb);
  return Object.assign(fake, {
    eventReads,
    discoveries,
    writes,
    events,
    files,
  });
}

interface ListedFile {
  path: string;
  content: string;
  sha256: string;
  touchedAtMs: number;
  touch: string;
}

async function listFiles(fake: ReturnType<typeof setup>): Promise<ListedFile[]> {
  const result = (await fake.harness.callRpc("list", {
    threadId: THREAD_ID,
    environmentId: ENVIRONMENT_ID,
  })) as { files: ListedFile[] };
  return result.files;
}

describe("requirements inline server", () => {
  it("lists only requirements.md files the agent touched inside the workspace, most recent first", async () => {
    const fake = setup({
      events: [
        readTool(1, 1_000, "src/readme.md"),
        readTool(2, 2_000, ".agents/plans/alpha/requirements.md"),
        editTool(3, 3_000, `${ROOT_PATH}/.agents/plans/alpha/requirements.md`),
        readTool(4, 4_000, "/etc/requirements.md"),
        editTool(5, 5_000, ".agents/plans/beta/requirements.md"),
        readTool(6, 6_000, "../outside/requirements.md"),
      ],
      files: {
        [`${ROOT_PATH}/.agents/plans/alpha/requirements.md`]: "alpha",
        [`${ROOT_PATH}/.agents/plans/beta/requirements.md`]: "beta",
      },
    });

    const result = await fake.harness.callRpc("list", {
      threadId: THREAD_ID,
      environmentId: ENVIRONMENT_ID,
    });

    expect(result).toEqual({
      files: [
        {
          path: ".agents/plans/beta/requirements.md",
          content: "beta",
          sha256: shaFor(
            `${ROOT_PATH}/.agents/plans/beta/requirements.md`,
            "beta",
          ),
          touchedAtMs: 5_000,
          touch: "edited",
        },
        {
          path: ".agents/plans/alpha/requirements.md",
          content: "alpha",
          sha256: shaFor(
            `${ROOT_PATH}/.agents/plans/alpha/requirements.md`,
            "alpha",
          ),
          touchedAtMs: 3_000,
          touch: "edited",
        },
      ],
    });
  });

  it("reads history backwards once, then only what arrived since", async () => {
    const fake = setup({
      events: [readTool(1, 1_000, ".agents/plans/alpha/requirements.md")],
      files: {
        [`${ROOT_PATH}/.agents/plans/alpha/requirements.md`]: "alpha",
        [`${ROOT_PATH}/.agents/plans/beta/requirements.md`]: "beta",
      },
    });

    await fake.harness.callRpc("list", {
      threadId: THREAD_ID,
      environmentId: ENVIRONMENT_ID,
    });
    expect(fake.eventReads[0]).toMatchObject({ order: "desc" });
    expect(fake.eventReads[0]?.afterSeq).toBeUndefined();

    fake.events.push(editTool(2, 9_000, ".agents/plans/beta/requirements.md"));
    const result = (await fake.harness.callRpc("list", {
      threadId: THREAD_ID,
      environmentId: ENVIRONMENT_ID,
    })) as { files: Array<{ path: string }> };

    expect(fake.eventReads[1]).toMatchObject({ order: "asc", afterSeq: "1" });
    expect(result.files.map((file) => file.path)).toEqual([
      ".agents/plans/beta/requirements.md",
      ".agents/plans/alpha/requirements.md",
    ]);
  });

  it("lists nothing for a thread whose environment has no workspace path", async () => {
    const fake = setup({
      events: [readTool(1, 1_000, ".agents/plans/alpha/requirements.md")],
      environmentPath: null,
    });

    await expect(
      fake.harness.callRpc("list", {
        threadId: THREAD_ID,
        environmentId: ENVIRONMENT_ID,
      }),
    ).resolves.toEqual({ files: [] });
    expect(fake.eventReads).toEqual([]);
  });

  it("saves a file inside the workspace against the version it opened", async () => {
    const fake = setup({
      files: { [`${ROOT_PATH}/.agents/plans/alpha/requirements.md`]: "old" },
    });

    const result = await fake.harness.callRpc("save", {
      threadId: THREAD_ID,
      environmentId: ENVIRONMENT_ID,
      path: ".agents/plans/alpha/requirements.md",
      content: "new",
      expectedSha256: "sha-old",
    });

    expect(result).toEqual({
      outcome: "saved",
      sha256: shaFor(`${ROOT_PATH}/.agents/plans/alpha/requirements.md`, "new"),
    });
    expect(fake.writes).toEqual([
      {
        path: `${ROOT_PATH}/.agents/plans/alpha/requirements.md`,
        rootPath: ROOT_PATH,
        hostId: "host-1",
        content: "new",
        contentEncoding: "utf8",
        expectedSha256: "sha-old",
      },
    ]);
  });

  it("reports a conflict with the version now on disk", async () => {
    const path = `${ROOT_PATH}/.agents/plans/alpha/requirements.md`;
    const fake = setup({
      files: { [path]: "agent wrote this" },
      write: () => ({ outcome: "conflict", currentSha256: "sha-disk" }),
    });

    await expect(
      fake.harness.callRpc("save", {
        threadId: THREAD_ID,
        environmentId: ENVIRONMENT_ID,
        path: ".agents/plans/alpha/requirements.md",
        content: "mine",
        expectedSha256: "sha-old",
      }),
    ).resolves.toEqual({
      outcome: "conflict",
      currentSha256: "sha-disk",
      content: "agent wrote this",
    });
  });

  it("lists and writes through the CLI", async () => {
    const fake = setup({
      events: [editTool(1, 2_000, ".agents/plans/alpha/requirements.md")],
      files: { [`${ROOT_PATH}/.agents/plans/alpha/requirements.md`]: "old" },
    });

    const listed = await fake.harness.runCli([
      "list",
      "--thread",
      THREAD_ID,
      "--json",
    ]);
    expect(listed.exitCode).toBe(0);
    expect(JSON.parse(listed.stdout)).toEqual({
      files: [
        {
          path: ".agents/plans/alpha/requirements.md",
          content: "old",
          sha256: shaFor(
            `${ROOT_PATH}/.agents/plans/alpha/requirements.md`,
            "old",
          ),
          touchedAtMs: 2_000,
          touch: "edited",
        },
      ],
    });

    const saved = await fake.harness.runCli([
      "save",
      "--thread",
      THREAD_ID,
      "--path",
      ".agents/plans/alpha/requirements.md",
      "--content",
      "new",
      "--expect",
      shaFor(`${ROOT_PATH}/.agents/plans/alpha/requirements.md`, "old"),
    ]);
    expect(saved.exitCode).toBe(0);
    expect(fake.files[`${ROOT_PATH}/.agents/plans/alpha/requirements.md`]).toBe(
      "new",
    );
  });

  it("lists a requirements.md a shell command named, resolved against the command's own directory", async () => {
    const fake = setup({
      events: [
        bashTool(
          1,
          2_000,
          "sed -i 's/old/new/' .agents/plans/alpha/requirements.md",
          ROOT_PATH,
        ),
        bashTool(
          2,
          3_000,
          "cat ../../.agents/plans/beta/requirements.md",
          `${ROOT_PATH}/apps/server`,
        ),
        bashTool(
          3,
          4_000,
          "sed -i 's/a/b/' .agents/plans/*/requirements.md",
          ROOT_PATH,
        ),
        bashTool(4, 5_000, "sed -i 's/a/b/' /etc/requirements.md", ROOT_PATH),
      ],
      files: {
        [`${ROOT_PATH}/.agents/plans/alpha/requirements.md`]: "alpha",
        [`${ROOT_PATH}/.agents/plans/beta/requirements.md`]: "beta",
      },
    });

    const result = (await fake.harness.callRpc("list", {
      threadId: THREAD_ID,
      environmentId: ENVIRONMENT_ID,
    })) as { files: Array<{ path: string; touch: string }> };

    expect(result.files.map((file) => [file.path, file.touch])).toEqual([
      [".agents/plans/beta/requirements.md", "touched"],
      [".agents/plans/alpha/requirements.md", "touched"],
    ]);
  });

  it("finds a requirements.md written by a command that never names it", async () => {
    const gamma = `${ROOT_PATH}/.agents/plans/gamma/requirements.md`;
    const fake = setup({
      events: [bashTool(1, 2_000, "python3 rewrite_criteria.py", ROOT_PATH)],
      discovered: [".agents/plans/gamma/requirements.md", "src/notes.md"],
      mtimes: { [gamma]: 2_500 },
      files: { [gamma]: "gamma" },
    });

    const result = (await fake.harness.callRpc("list", {
      threadId: THREAD_ID,
      environmentId: ENVIRONMENT_ID,
    })) as { files: Array<{ path: string; touch: string }> };

    expect(fake.discoveries).toHaveLength(1);
    expect(result.files.map((file) => [file.path, file.touch])).toEqual([
      [".agents/plans/gamma/requirements.md", "touched"],
    ]);
  });

  it("lists nothing for requirements.md files that only exist in a workspace a command ran in", async () => {
    const alpha = `${ROOT_PATH}/.agents/plans/alpha/requirements.md`;
    const beta = `${ROOT_PATH}/.agents/plans/beta/requirements.md`;
    const fake = setup({
      events: [bashTool(1, 5_000, "git status", ROOT_PATH)],
      discovered: [
        ".agents/plans/alpha/requirements.md",
        ".agents/plans/beta/requirements.md",
      ],
      mtimes: { [alpha]: 1_000, [beta]: 4_999 },
      files: { [alpha]: "alpha", [beta]: "beta" },
    });

    expect(await listFiles(fake)).toEqual([]);
    expect(fake.discoveries).toHaveLength(1);
  });

  it("lists a requirements.md whose bytes changed since the plugin first saw it", async () => {
    vi.useFakeTimers();
    try {
      const gamma = `${ROOT_PATH}/.agents/plans/gamma/requirements.md`;
      vi.setSystemTime(50_000);
      const fake = setup({
        events: [bashTool(1, 2_000, "python3 rewrite_criteria.py", ROOT_PATH)],
        discovered: [".agents/plans/gamma/requirements.md"],
        mtimes: { [gamma]: 1_000 },
        files: { [gamma]: "gamma" },
      });

      expect(await listFiles(fake)).toEqual([]);

      vi.setSystemTime(90_000);
      fake.files[gamma] = "gamma, rewritten";
      fake.events.push(
        bashTool(2, 80_000, "python3 rewrite_criteria.py", ROOT_PATH),
      );

      expect(await listFiles(fake)).toEqual([
        {
          path: ".agents/plans/gamma/requirements.md",
          content: "gamma, rewritten",
          sha256: shaFor(gamma, "gamma, rewritten"),
          touchedAtMs: 90_000,
          touch: "touched",
        },
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("lists a requirements.md whose mtime is newer than the thread's first event", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(60_000);
      const gamma = `${ROOT_PATH}/.agents/plans/gamma/requirements.md`;
      const fake = setup({
        events: [bashTool(1, 2_000, "python3 rewrite_criteria.py", ROOT_PATH)],
        discovered: [".agents/plans/gamma/requirements.md"],
        mtimes: { [gamma]: 2_500 },
        files: { [gamma]: "gamma" },
      });

      expect(await listFiles(fake)).toEqual([
        {
          path: ".agents/plans/gamma/requirements.md",
          content: "gamma",
          sha256: shaFor(gamma, "gamma"),
          touchedAtMs: 60_000,
          touch: "touched",
        },
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps requirements.md files with no evidence out of the twelve listed slots", async () => {
    const discovered = Array.from(
      { length: 20 },
      (_, index) => `.agents/plans/plan-${index}/requirements.md`,
    );
    const real = `${ROOT_PATH}/.agents/plans/real/requirements.md`;
    const files: Record<string, string> = { [real]: "real" };
    const mtimes: Record<string, number> = { [real]: 500 };
    for (const path of discovered) {
      files[`${ROOT_PATH}/${path}`] = `body of ${path}`;
      mtimes[`${ROOT_PATH}/${path}`] = 500;
    }
    const fake = setup({
      events: [
        readTool(1, 3_000, ".agents/plans/real/requirements.md"),
        bashTool(2, 4_000, "ls .agents/plans", ROOT_PATH),
      ],
      discovered,
      files,
      mtimes,
    });

    expect((await listFiles(fake)).map((file) => file.path)).toEqual([
      ".agents/plans/real/requirements.md",
    ]);
  });

  it("marks a file edited when its bytes moved, and not after this plugin's own save", async () => {
    const absolute = `${ROOT_PATH}/.agents/plans/alpha/requirements.md`;
    const fake = setup({
      events: [readTool(1, 1_000, ".agents/plans/alpha/requirements.md")],
      files: { [absolute]: "short" },
    });
    const read = async () =>
      (
        (await fake.harness.callRpc("list", {
          threadId: THREAD_ID,
          environmentId: ENVIRONMENT_ID,
        })) as {
          files: Array<{ touch: string; sha256: string; touchedAtMs: number }>;
        }
      ).files[0];

    expect(await read()).toMatchObject({
      touch: "read",
      sha256: shaFor(absolute, "short"),
    });

    fake.files[absolute] = "a much longer version";
    expect(await read()).toMatchObject({
      touch: "edited",
      sha256: shaFor(absolute, "a much longer version"),
    });

    await fake.harness.callRpc("save", {
      threadId: THREAD_ID,
      environmentId: ENVIRONMENT_ID,
      path: ".agents/plans/alpha/requirements.md",
      content: "written by the card",
      expectedSha256: shaFor(absolute, "a much longer version"),
    });
    expect(await read()).toMatchObject({
      touch: "edited",
      sha256: shaFor(absolute, "written by the card"),
    });
  });

  it("refuses to write a path outside the workspace or a file that is not requirements.md", async () => {
    const fake = setup({ files: {} });

    await expect(
      fake.harness.callRpc("save", {
        threadId: THREAD_ID,
        environmentId: ENVIRONMENT_ID,
        path: "../outside/requirements.md",
        content: "mine",
        expectedSha256: null,
      }),
    ).rejects.toThrow(/outside the thread's workspace/u);

    await expect(
      fake.harness.callRpc("save", {
        threadId: THREAD_ID,
        environmentId: ENVIRONMENT_ID,
        path: ".agents/plans/alpha/notes.md",
        content: "mine",
        expectedSha256: null,
      }),
    ).rejects.toThrow(/Only requirements\.md files/u);
    expect(fake.writes).toEqual([]);
  });
});
