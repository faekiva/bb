import { experimental_BbHttpError as BbHttpError } from "@get-bb/plugin-sdk";
import {
  createFakePluginHost,
  makeThreadResponse,
} from "@get-bb/plugin-sdk/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import plugin from "../server.js";
import { GRAPH_CHANNEL, graphSnapshotSchema } from "../src/rpc.js";

type Thread = ReturnType<typeof makeThreadResponse> & {
  statusChangedAt: number;
};

interface ListArgs {
  limit?: number | string;
  offset?: number;
  cursor?: string;
}

interface Mention {
  start: number;
  end: number;
  resource: {
    kind: "thread";
    threadId: string;
    projectId: string;
    label: string;
  };
}

interface Prompt {
  id: string;
  createdAt: number;
  input: { type: "text"; text: string; mentions: Mention[] }[];
  projectId: string;
  threadId: string;
  scope: "thread";
}

function mention(threadId: string): Mention {
  return {
    start: 0,
    end: 1,
    resource: { kind: "thread", threadId, projectId: "proj_a", label: "Label" },
  };
}

function prompt(
  id: string,
  threadId: string,
  text: string,
  mentions: Mention[] = [],
): Prompt {
  return {
    id,
    createdAt: Number(id.replace(/\D/g, "")),
    input: [{ type: "text", text, mentions }],
    projectId: "proj_a",
    threadId,
    scope: "thread",
  };
}

function threadAt(
  id: string,
  createdAt: number,
  overrides: Partial<Thread> = {},
): Thread {
  const { statusChangedAt = createdAt, ...thread } = overrides;
  return {
    ...makeThreadResponse({
      id,
      projectId: "proj_a",
      title: `Title ${id}`,
      createdAt,
      ...thread,
    }),
    statusChangedAt,
  };
}

type Harness = ReturnType<typeof createFakePluginHost>["harness"];

const hosts: { dispose(): Promise<void> }[] = [];

function setup(
  threads: Thread[],
  prompts: Prompt[] = [],
  similarities: Record<string, number> | Error = {},
) {
  const searchThreads = vi.fn(async (_args: { query: string }) => {
    if (similarities instanceof Error) throw similarities;
    const group = (archived: boolean) => {
      const results = threads
        .filter(
          ({ id, archivedAt }) =>
            id in similarities && (archivedAt !== null) === archived,
        )
        .map((thread) => ({
          thread,
          similarity: similarities[thread.id],
          matches: [],
        }));
      return { total: results.length, totalCapped: false, results };
    };
    return { active: group(false), archived: group(true) };
  });
  const listThreads = vi.fn(async (args: ListArgs = {}) => {
    const offset = args.offset ?? 0;
    return threads.slice(offset, offset + Number(args.limit ?? "100"));
  });
  const listPrompts = vi.fn(async (args: ListArgs = {}) => {
    const newest = [...prompts].sort((a, b) => b.createdAt - a.createdAt);
    const start = Number(args.cursor ?? "0");
    const end = start + Number(args.limit ?? "100");
    return {
      entries: newest.slice(start, end),
      nextCursor: end < newest.length ? String(end) : null,
    };
  });
  const fake = createFakePluginHost({
    pluginId: "thread-graph",
    sdk: {
      threads: { list: listThreads, search: searchThreads },
      projects: {
        list: async () => [
          { id: "proj_a", name: "Alpha" },
          { id: "proj_b", name: "Beta" },
        ],
      },
      experimental_promptHistory: { list: listPrompts },
    },
  });
  plugin(fake.bb);
  hosts.push(fake.harness);
  return { ...drive(fake.harness), listThreads, listPrompts, searchThreads };
}

function drive(harness: Harness) {
  const { behavior } = harness;
  const load = async () =>
    graphSnapshotSchema.parse(await behavior.callRpc("graph", {}));
  return {
    harness,
    behavior,
    load,
    loadWithMentions: () =>
      vi.waitFor(async () => {
        const graph = await load();
        expect(graph.mentionsPending).toBe(false);
        return graph;
      }, 5_000),
    restart: async () => {
      const next = await harness.lifecycle.reload(plugin);
      hosts.push(next.harness);
      return drive(next.harness);
    },
  };
}

afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(hosts.splice(0).map((host) => host.dispose()));
});

const FAMILY = [
  threadAt("thr_a", 1),
  threadAt("thr_b", 2, { parentThreadId: "thr_a" }),
  threadAt("thr_c", 3, {
    title: null,
    titleFallback: "Continue from @thread:thr_b please\nmore",
    archivedAt: 9,
  }),
  threadAt("thr_d", 4, { sourceThreadId: "thr_c", projectId: "proj_b" }),
  threadAt("thr_e", 5),
  threadAt("thr_f", 6),
];

describe("graph rpc", () => {
  it("links children, handoffs, forks and mentioned threads", async () => {
    const { loadWithMentions } = setup(FAMILY, [
      prompt("p1", "thr_e", "look at this", [mention("thr_d")]),
    ]);

    const graph = await loadWithMentions();

    expect(graph.links).toHaveLength(4);
    expect(graph.links).toEqual(
      expect.arrayContaining([
        { from: "thr_a", to: "thr_b", kind: "child" },
        { from: "thr_b", to: "thr_c", kind: "handoff" },
        { from: "thr_c", to: "thr_d", kind: "fork" },
        { from: "thr_d", to: "thr_e", kind: "mention" },
      ]),
    );
    expect(graph.threads.find((entry) => entry.id === "thr_c")).toMatchObject({
      title: "Continue from @thread:thr_b please",
      archived: true,
    });
    expect(graph.projects).toEqual([
      { id: "proj_a", name: "Alpha" },
      { id: "proj_b", name: "Beta" },
    ]);
  });

  it("answers one thread's branch, with the threads that would archive it", async () => {
    const { behavior } = setup(FAMILY, []);

    const branch = graphSnapshotSchema.parse(
      await behavior.callRpc("branch", { threadId: "thr_b" }),
    );
    const unknown = graphSnapshotSchema.parse(
      await behavior.callRpc("branch", { threadId: "thr_gone" }),
    );

    expect(branch.threads.map(({ id }) => id)).toEqual([
      "thr_d",
      "thr_c",
      "thr_b",
      "thr_a",
    ]);
    expect(branch.links).toHaveLength(3);
    expect(
      branch.threads.find(({ id }) => id === "thr_b")?.archivedWith,
    ).toEqual(["thr_a"]);
    expect(unknown.threads).toEqual([]);
  });

  it("reads a handoff from a renamed thread's prompt and ignores unknown threads", async () => {
    const { loadWithMentions } = setup(FAMILY, [
      prompt("p1", "thr_f", "Continue from @thread:thr_e", [mention("thr_e")]),
      prompt("p2", "thr_f", "see", [mention("thr_gone")]),
      prompt("p3", "thr_e", "text only @thread:thr_a"),
    ]);

    const { links } = await loadWithMentions();

    const touching = links.filter((link) =>
      [link.from, link.to].some((id) => id === "thr_e" || id === "thr_f"),
    );
    expect(touching).toEqual([{ from: "thr_e", to: "thr_f", kind: "handoff" }]);
  });

  it("reads every page of threads and prompts", async () => {
    const threads = Array.from({ length: 1_001 }, (_, index) =>
      threadAt(`thr_${index}`, index),
    );
    const prompts = Array.from({ length: 21 }, (_, index) =>
      prompt(
        `p${index + 1}`,
        "thr_1",
        "x",
        index === 0 ? [mention("thr_0")] : [],
      ),
    );
    const { load, loadWithMentions, listThreads, listPrompts } = setup(
      threads,
      prompts,
    );
    await load();
    expect(listThreads).toHaveBeenCalledTimes(3);
    await vi.waitFor(() => expect(listPrompts).toHaveBeenCalledTimes(2));

    const graph = await loadWithMentions();

    expect(graph.threads).toHaveLength(1_001);
    expect(graph.links).toEqual([
      { from: "thr_0", to: "thr_1", kind: "mention" },
    ]);
  });

  it("draws the other links before the prompt history has been read", async () => {
    const { load, loadWithMentions, listPrompts, harness } = setup(FAMILY, [
      prompt("p1", "thr_e", "see", [mention("thr_f")]),
    ]);
    const real = listPrompts.getMockImplementation()!;
    let finishHistory = () => {};
    const history = new Promise<void>((resolve) => {
      finishHistory = resolve;
    });
    listPrompts.mockImplementationOnce(async (args) => {
      await history;
      return real(args);
    });

    const early = await load();
    const signalsBefore = harness.realtimeSignals.length;
    finishHistory();
    await vi.waitFor(() =>
      expect(harness.realtimeSignals.length).toBe(signalsBefore + 1),
    );
    const late = await loadWithMentions();

    expect(early.mentionsPending).toBe(true);
    expect(early.links.map(({ kind }) => kind).sort()).toEqual([
      "child",
      "fork",
      "handoff",
    ]);
    expect(harness.realtimeSignals.at(-1)?.channel).toBe(GRAPH_CHANNEL);
    expect(late.links).toContainEqual({
      from: "thr_f",
      to: "thr_e",
      kind: "mention",
    });
  });

  it("keeps mention links over a restart and reads one small page instead of the history", async () => {
    const prompts = Array.from({ length: 50 }, (_, index) =>
      prompt(
        `p${index + 1}`,
        "thr_e",
        "x",
        index === 0 ? [mention("thr_f")] : [],
      ),
    );
    const first = setup(FAMILY, prompts);
    await first.loadWithMentions();
    const second = await first.restart();
    first.listPrompts.mockClear();

    const graph = await second.load();

    expect(graph.mentionsPending).toBe(false);
    expect(graph.links).toContainEqual({
      from: "thr_f",
      to: "thr_e",
      kind: "mention",
    });
    expect(first.listPrompts.mock.calls.map(([args]) => args)).toEqual([
      expect.objectContaining({ limit: "20" }),
    ]);
  });

  it("reads the whole history after a restart that interrupted the first read", async () => {
    const prompts = Array.from({ length: 50 }, (_, index) =>
      prompt(
        `p${index + 1}`,
        "thr_e",
        "x",
        index === 0 ? [mention("thr_f")] : [],
      ),
    );
    const first = setup(FAMILY, prompts);
    await first.load();
    const second = await first.restart();

    const { links } = await second.loadWithMentions();

    expect(links).toContainEqual({
      from: "thr_f",
      to: "thr_e",
      kind: "mention",
    });
  });

  it("answers the last graph and branch without reading anything", async () => {
    const { behavior, load, listThreads } = setup(FAMILY);
    const before = await behavior.callRpc("lastGraph", {});
    const graph = await load();
    listThreads.mockClear();

    const last = await behavior.callRpc("lastGraph", {});
    const branch = graphSnapshotSchema.parse(
      await behavior.callRpc("lastBranch", { threadId: "thr_b" }),
    );
    const unknown = await behavior.callRpc("lastBranch", {
      threadId: "thr_gone",
    });

    expect(before).toBeNull();
    expect(last).toEqual(graph);
    expect(branch.threads).toHaveLength(4);
    expect(unknown).toBeNull();
    expect(listThreads).not.toHaveBeenCalled();
  });

  it("reads only new prompts on later loads", async () => {
    const prompts = Array.from({ length: 300 }, (_, index) =>
      prompt(`p${index + 1}`, "thr_e", "x"),
    );
    const { load, loadWithMentions, listPrompts } = setup(FAMILY, prompts);
    await loadWithMentions();
    listPrompts.mockClear();
    for (let index = 0; index < 150; index += 1) {
      prompts.push(prompt(`p${2_000 + index}`, "thr_e", "x"));
    }
    prompts.push(prompt("p1999", "thr_e", "see", [mention("thr_f")]));

    const { links } = await load();

    expect(links).toContainEqual({
      from: "thr_f",
      to: "thr_e",
      kind: "mention",
    });
    expect(listPrompts.mock.calls.map(([args]) => args?.limit)).toEqual([
      "20",
      "100",
      "100",
    ]);
  });

  it("continues a prompt load that failed part way", async () => {
    const prompts = Array.from({ length: 30 }, (_, index) =>
      prompt(
        `p${index + 1}`,
        "thr_e",
        "x",
        index === 0 ? [mention("thr_f")] : [],
      ),
    );
    const { load, loadWithMentions, listPrompts, harness } = setup(
      FAMILY,
      prompts,
    );
    const real = listPrompts.getMockImplementation()!;
    listPrompts
      .mockImplementationOnce(real)
      .mockRejectedValueOnce(new Error("history unavailable"));

    await load();
    await vi.waitFor(() =>
      expect(harness.inspection.logEntries).toContainEqual(
        expect.objectContaining({
          level: "warn",
          message: expect.stringContaining("history unavailable"),
        }),
      ),
    );
    expect(listPrompts).toHaveBeenCalledTimes(2);
    await load();
    await vi.waitFor(() => expect(listPrompts).toHaveBeenCalledTimes(3));
    const { links } = await loadWithMentions();

    expect(links).toContainEqual({
      from: "thr_f",
      to: "thr_e",
      kind: "mention",
    });
  });

  it("shares one queued load between requests that arrive together", async () => {
    const { load, listThreads } = setup(FAMILY);

    const results = await Promise.all([load(), load(), load()]);

    expect(results[1]).toEqual(results[0]);
    expect(listThreads.mock.calls.length).toBeLessThanOrEqual(2);
  });
});

const SEARCH_OFF = new BbHttpError({
  body: {},
  code: "not_configured",
  message: "Semantic search is off.",
  status: 501,
});

describe("related rpc", () => {
  it("answers active and archived threads close to the text", async () => {
    const { behavior, searchThreads } = setup(FAMILY, [], {
      thr_b: 0.7,
      thr_c: 0.8,
    });

    const answer = await behavior.callRpc("related", { text: " alerts " });

    expect(answer).toEqual({
      status: "found",
      threads: [
        { threadId: "thr_b", similarity: 0.7 },
        { threadId: "thr_c", similarity: 0.8 },
      ],
    });
    expect(searchThreads).toHaveBeenCalledWith(
      expect.objectContaining({ query: "alerts", mode: "semantic" }),
    );
  });

  it("tells a search that is turned off from one that failed", async () => {
    const off = setup(FAMILY, [], SEARCH_OFF);
    const failing = setup(FAMILY, [], new Error("memory is down"));

    expect(await off.behavior.callRpc("related", { text: "alerts" })).toEqual({
      status: "off",
    });
    await expect(
      failing.behavior.callRpc("related", { text: "alerts" }),
    ).rejects.toThrow("memory is down");
  });
});

describe("graph signal", () => {
  it("publishes once for a burst of thread events", async () => {
    vi.useFakeTimers();
    const { harness, behavior } = setup(FAMILY);

    await behavior.emitThreadEvent("thread.created", { thread: FAMILY[0]! });
    await behavior.emitThreadEvent("thread.archived", { thread: FAMILY[1]! });
    expect(harness.realtimeSignals).toEqual([]);
    await vi.advanceTimersByTimeAsync(1_000);

    expect(harness.realtimeSignals.map((signal) => signal.channel)).toEqual([
      GRAPH_CHANNEL,
    ]);
  });
});

describe("bb thread-graph", () => {
  it("waits for the prompt history, so mentions are never missing", async () => {
    const { behavior } = setup(FAMILY, [
      ...Array.from({ length: 30 }, (_, index) =>
        prompt(`p${index + 2}`, "thr_f", "x"),
      ),
      prompt("p1", "thr_f", "see", [mention("thr_e")]),
    ]);

    const shown = await behavior.runCli(["show", "thr_f"]);

    expect(shown.stdout).toContain("(mentions thr_e)");
  });

  it("lists linked branches and reports how many it left out", async () => {
    const { behavior } = setup([
      ...FAMILY,
      threadAt("thr_g", 7, { parentThreadId: "thr_f" }),
    ]);

    const text = await behavior.runCli(["list", "--limit", "1"]);
    const json = await behavior.runCli(["list", "--json"]);

    expect(text.exitCode).toBe(0);
    expect(text.stdout).toContain(
      "thr_f  2 threads, 2 open  last active 1970-01-01T00:00Z  Title thr_f",
    );
    expect(text.stdout).toContain("... 1 more");
    expect(JSON.parse(json.stdout)).toMatchObject({
      total: 2,
      branches: [
        { id: "thr_f", threadCount: 2 },
        { id: "thr_a", threadCount: 4, openCount: 3 },
      ],
    });
  });

  it("puts a reused root's branch first and prints when each thread was last active", async () => {
    const reusedAt = Date.UTC(2026, 0, 2, 3, 4);
    const { behavior } = setup([
      threadAt("thr_a", 1, { statusChangedAt: reusedAt, updatedAt: 1 }),
      threadAt("thr_b", 2, { parentThreadId: "thr_a", updatedAt: 9e12 }),
      threadAt("thr_c", 3),
      threadAt("thr_d", 4, { parentThreadId: "thr_c", updatedAt: 9e12 }),
      threadAt("thr_e", 5, { parentThreadId: "thr_d", status: "active" }),
    ]);

    const list = JSON.parse((await behavior.runCli(["list", "--json"])).stdout);
    const reused = await behavior.runCli(["show", "thr_a"]);
    const running = await behavior.runCli(["show", "thr_e"]);

    expect(list.branches).toMatchObject([
      { id: "thr_c", freshestThread: { id: "thr_e" } },
      {
        id: "thr_a",
        newestThread: { id: "thr_b" },
        freshestThread: { id: "thr_a", lastActiveAt: reusedAt },
      },
    ]);
    expect(reused.stdout).toContain(
      "thr_a  created 1970-01-01T00:00Z  last active 2026-01-02T03:04Z",
    );
    expect(running.stdout).toContain("last active now  active  Title thr_e");
  });

  it("filters by text and project name", async () => {
    const { behavior } = setup(FAMILY);

    const byProject = await behavior.runCli(["list", "--project", "beta"]);
    const byText = await behavior.runCli(["list", "--text", "nothing here"]);
    const unknown = await behavior.runCli(["list", "--project", "gamma"]);

    expect(byProject.stdout).toContain("thr_a  4 threads");
    expect(byText.stdout).toContain("No linked threads found.");
    expect(unknown.exitCode).not.toBe(0);
    expect(unknown.stderr).toContain("No project gamma");
  });

  it("lists branches about a subject, closest first, within the other filters", async () => {
    const { behavior } = setup(
      [
        ...FAMILY,
        threadAt("thr_g", 7, { parentThreadId: "thr_f" }),
        threadAt("thr_h", 8),
      ],
      [],
      { thr_b: 0.7, thr_c: 0.75, thr_g: 0.9, thr_h: 0.95 },
    );

    const text = await behavior.runCli(["list", "--about", "alerts"]);
    const json = await behavior.runCli([
      "list",
      "--about",
      "alerts",
      "--project",
      "beta",
      "--json",
    ]);

    expect(text.stdout.trim().split("\n")).toEqual([
      expect.stringMatching(/^thr_f .*\(closest: thr_g Title thr_g\)$/),
      expect.stringMatching(/^thr_a .*\(closest: thr_c /),
    ]);
    expect(JSON.parse(json.stdout)).toMatchObject({
      total: 1,
      branches: [
        {
          id: "thr_a",
          matches: [
            { threadId: "thr_c", similarity: 0.75 },
            { threadId: "thr_b", similarity: 0.7, title: "Title thr_b" },
          ],
        },
      ],
    });
  });

  it("says how to go on when it cannot search by meaning", async () => {
    const off = setup(FAMILY, [], SEARCH_OFF);

    const about = await off.behavior.runCli(["list", "--about", "alerts"]);
    const short = await off.behavior.runCli(["list", "--about", " a "]);

    expect(about.exitCode).not.toBe(0);
    expect(about.stderr).toContain("Turn on the Semantic search plugin");
    expect(short.exitCode).not.toBe(0);
    expect(short.stderr).toContain("at least 2 characters");
  });

  it("shows the branch of a thread with its relations", async () => {
    const { behavior } = setup(FAMILY);

    const shown = await behavior.runCli(["show", "thr_c"]);
    const missing = await behavior.runCli(["show", "thr_gone"]);

    const lines = shown.stdout.trim().split("\n");
    expect(lines[0]).toBe("Title thr_a: 4 threads, 3 open");
    expect(lines.slice(1).map((line) => line.split("  ")[0])).toEqual([
      "thr_d",
      "thr_c",
      "thr_b",
      "thr_a",
    ]);
    expect(lines[2]).toContain("archived");
    expect(lines[2]).toContain("(continues thr_b)");
    expect(missing.exitCode).not.toBe(0);
    expect(missing.stderr).toContain("No thread thr_gone in the graph");
  });
});
