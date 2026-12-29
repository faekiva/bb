// @vitest-environment jsdom
import { cleanup, fireEvent, within } from "@testing-library/react";
import { experimental_makeActionContext } from "@get-bb/plugin-sdk/testing";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  GRAPH_CHANNEL,
  threadGraphRpcContract,
  type GraphSnapshot,
  type RelatedThreads,
} from "../src/rpc.js";
import { resetBranchFilter } from "../src/ui/use-branch-filter.js";
import { link, thread } from "./fixtures.js";

const app = await loadPluginApp(() => import("../app.js"));
const { experimental_useAppPanel, useBbNavigate, useSdk } =
  await import("@get-bb/plugin-sdk/app");
const panel = app.navPanels[0]!;
const showInGraph = app.threadActions.find(({ id }) => id === "show-in-graph")!;

const scrolledTo: (string | null)[] = [];

beforeEach(() => {
  scrolledTo.length = 0;
  Element.prototype.scrollIntoView = function scrollIntoView() {
    scrolledTo.push(this.getAttribute("data-thread-id"));
  };
});

afterEach(() => {
  cleanup();
  resetBranchFilter();
  vi.restoreAllMocks();
});

const SNAPSHOT: GraphSnapshot = {
  threads: [
    thread("thr_plan", 1, { title: "Plan the graph" }),
    thread("thr_build", 2, { title: "Build the graph", status: "active" }),
    thread("thr_old", 3, { title: "Old root", archived: true }),
    thread("thr_older", 4, {
      title: "Old child",
      archived: true,
      projectId: "proj_b",
    }),
    thread("thr_alone", 5, { title: "On its own" }),
  ],
  links: [
    link("thr_plan", "thr_build", "handoff"),
    link("thr_old", "thr_older", "child"),
  ],
  projects: [
    { id: "proj_a", name: "Alpha" },
    { id: "proj_b", name: "Beta" },
  ],
  mentionsPending: false,
};

function longBranch(count: number): GraphSnapshot {
  const ids = Array.from({ length: count }, (_, index) => `thr_${index}`);
  return {
    threads: ids.map((id, index) => thread(id, index)),
    links: ids.slice(1).map((id, index) => link(ids[index]!, id, "handoff")),
    projects: [],
    mentionsPending: false,
  };
}

function renderPanel(
  graph: () => GraphSnapshot | Promise<GraphSnapshot>,
  subPath = "",
  lastGraph: () => GraphSnapshot | null = () => null,
  related: () => RelatedThreads | Promise<RelatedThreads> = () => ({
    status: "off",
  }),
) {
  return renderSlot(
    panel,
    { subPath },
    {
      experimental_rpcContract: threadGraphRpcContract,
      rpc: { graph, lastGraph, related },
    },
  );
}

function rowIds(container: HTMLElement): (string | null)[] {
  return [...container.querySelectorAll("[data-thread-id]")].map((row) =>
    row.getAttribute("data-thread-id"),
  );
}

describe("given linked and unlinked threads", () => {
  it("when the panel opens, then each branch lists its threads newest first and unlinked threads are left out", async () => {
    const view = renderPanel(() => SNAPSHOT);
    const branch = await view.findByRole("region", { name: "Plan the graph" });

    expect(rowIds(branch)).toEqual(["thr_build", "thr_plan"]);
    expect(within(branch).getByText("2 threads · 2 open")).toBeTruthy();
    expect(within(branch).getByText("continues Plan the graph")).toBeTruthy();
    expect(branch.querySelector('[data-link-kind="handoff"]')).not.toBeNull();
    expect(
      branch.querySelector('[data-thread-status-glyph="runtime"]'),
    ).not.toBeNull();
    expect(rowIds(view.container)).toEqual([
      "thr_build",
      "thr_plan",
      "thr_older",
      "thr_old",
    ]);
  });

  it("when a title is clicked, then that thread opens", async () => {
    const view = renderPanel(() => SNAPSHOT);
    fireEvent.click(await view.findByRole("link", { name: "Build the graph" }));

    expect(view.inspection.navigateCalls).toEqual([
      { method: "toThread", threadId: "thr_build" },
    ]);
  });

  it("when a title is clicked with a modifier, then the browser handles the link", async () => {
    const view = renderPanel(() => SNAPSHOT);
    const title = await view.findByRole("link", { name: "Build the graph" });
    title.addEventListener("click", (event) => event.preventDefault());
    fireEvent.click(title, { ctrlKey: true });

    expect(title.getAttribute("href")).toContain("thr_build");
    expect(view.inspection.navigateCalls).toEqual([]);
  });

  it("when the switches change, then archived branches go and unlinked threads appear", async () => {
    const view = renderPanel(() => SNAPSHOT);
    fireEvent.click(
      await view.findByRole("switch", { name: "Has open threads" }),
    );
    await vi.waitFor(() =>
      expect(rowIds(view.container)).toEqual(["thr_build", "thr_plan"]),
    );

    fireEvent.click(view.getByRole("switch", { name: "Unlinked threads" }));
    await vi.waitFor(() =>
      expect(rowIds(view.container)).toEqual([
        "thr_build",
        "thr_plan",
        "thr_alone",
      ]),
    );
  });

  it("when the panel closes and opens again, then the title filter is still applied", async () => {
    const first = renderPanel(() => SNAPSHOT);
    fireEvent.change(await first.findByRole("searchbox"), {
      target: { value: "old child" },
    });
    await vi.waitFor(() =>
      expect(rowIds(first.container)).toEqual(["thr_older", "thr_old"]),
    );
    first.unmount();

    const second = renderPanel(() => SNAPSHOT);
    expect(await second.findByDisplayValue("old child")).toBeTruthy();
    expect(rowIds(second.container)).toEqual(["thr_older", "thr_old"]);
  });

  it("when the server reports a change, then the graph loads again", async () => {
    let snapshot = SNAPSHOT;
    const view = renderPanel(() => snapshot);
    await view.findByRole("region", { name: "Plan the graph" });

    snapshot = {
      ...SNAPSHOT,
      threads: [...SNAPSHOT.threads, thread("thr_new", 9, { title: "Newest" })],
      links: [...SNAPSHOT.links, link("thr_build", "thr_new", "mention")],
    };
    await view.emitRealtime(GRAPH_CHANNEL, {});

    expect(await view.findByRole("link", { name: "Newest" })).toBeTruthy();
  });
});

describe("given a plugin that finds threads by meaning", () => {
  const search = async (
    text: string,
    related: () => RelatedThreads | Promise<RelatedThreads>,
    graph = SNAPSHOT,
  ) => {
    const view = renderPanel(
      () => graph,
      "",
      () => null,
      related,
    );
    fireEvent.change(await view.findByRole("searchbox"), {
      target: { value: text },
    });
    return view;
  };
  const found = (...threads: [string, number][]): RelatedThreads => ({
    status: "found",
    threads: threads.map(([threadId, similarity]) => ({
      threadId,
      similarity,
    })),
  });

  it("when a search has title matches, then they show at once and other branches follow under Related with the matched thread highlighted", async () => {
    let answer = (_related: RelatedThreads) => {};
    const view = await search(
      "build",
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    );
    await vi.waitFor(() =>
      expect(rowIds(view.container)).toEqual(["thr_build", "thr_plan"]),
    );
    expect(view.getByText("Finding related branches…")).toBeTruthy();

    await vi.waitFor(() =>
      expect(view.inspection.rpcCalls).toContainEqual(
        expect.objectContaining({
          method: "related",
          input: { text: "build" },
        }),
      ),
    );
    answer(found(["thr_plan", 0.9], ["thr_old", 0.7], ["thr_alone", 0.65]));

    const related = await view.findByRole("region", { name: "Related" });
    await vi.waitFor(() =>
      expect(rowIds(related)).toEqual(["thr_older", "thr_old"]),
    );
    expect(rowIds(view.container)).toEqual([
      "thr_build",
      "thr_plan",
      "thr_older",
      "thr_old",
    ]);
    const highlighted = [
      ...related.querySelectorAll("[data-thread-id].bg-surface-selected"),
    ].map((row) => row.getAttribute("data-thread-id"));
    expect(highlighted).toEqual(["thr_old"]);
  });

  it("when only meaning matches, then branches are ordered by their closest thread and the filters still apply", async () => {
    const view = await search("alerts", () =>
      found(
        ["thr_alone", 0.95],
        ["thr_older", 0.9],
        ["thr_plan", 0.8],
        ["thr_old", 0.6],
      ),
    );
    await vi.waitFor(() =>
      expect(rowIds(view.container)).toEqual([
        "thr_older",
        "thr_old",
        "thr_build",
        "thr_plan",
      ]),
    );

    fireEvent.click(view.getByRole("switch", { name: "Has open threads" }));
    fireEvent.click(view.getByRole("switch", { name: "Unlinked threads" }));
    await vi.waitFor(() =>
      expect(rowIds(view.container)).toEqual([
        "thr_alone",
        "thr_build",
        "thr_plan",
      ]),
    );
  });

  it("when an old thread of a long branch matches, then the rows reach down to it", async () => {
    const view = await search(
      "alerts",
      () => found(["thr_2", 0.8]),
      longBranch(20),
    );
    await vi.waitFor(() => expect(rowIds(view.container).at(-1)).toBe("thr_2"));
  });

  it("when the search fails, then the title matches stay and a note says so", async () => {
    const view = await search("build", () => {
      throw new Error("memory is down");
    });
    expect(
      await view.findByText("Couldn’t find related branches"),
    ).toBeTruthy();
    expect(rowIds(view.container)).toEqual(["thr_build", "thr_plan"]);
  });

  it("when no plugin finds threads by meaning, then there is no Related group", async () => {
    const view = await search("nothing like this", () => ({ status: "off" }));
    expect(
      await view.findByText("No branches match these filters."),
    ).toBeTruthy();
    expect(view.queryByRole("region", { name: "Related" })).toBeNull();
  });
});

describe("given a graph the server has already built", () => {
  it("when the panel opens, then the last graph shows until the fresh one arrives", async () => {
    let answer = (_graph: GraphSnapshot) => {};
    const fresh = new Promise<GraphSnapshot>((resolve) => {
      answer = resolve;
    });
    const view = renderPanel(
      () => fresh,
      "",
      () => SNAPSHOT,
    );
    await view.findByRole("link", { name: "Build the graph" });

    answer({
      ...SNAPSHOT,
      threads: SNAPSHOT.threads.map((entry) =>
        entry.id === "thr_build" ? { ...entry, title: "Fresh title" } : entry,
      ),
    });

    expect(await view.findByRole("link", { name: "Fresh title" })).toBeTruthy();
    expect(view.queryByRole("link", { name: "Build the graph" })).toBeNull();
  });

  it("when older prompts are still being read, then the panel says links may be missing", async () => {
    const view = renderPanel(() => ({ ...SNAPSHOT, mentionsPending: true }));

    expect((await view.findByRole("status")).textContent).toContain(
      "Still reading older prompts",
    );
  });
});

describe("given a root thread that was used again after its handoffs", () => {
  const HOUR = 3_600_000;

  function reusedRoot(count: number): GraphSnapshot {
    const now = Date.now();
    const graph = longBranch(count);
    return {
      ...graph,
      threads: graph.threads.map((entry, index) => ({
        ...entry,
        createdAt: now - (count - index) * 24 * HOUR,
        lastActiveAt:
          index === 0 ? now - 2 * HOUR : now - (count - index) * 24 * HOUR,
      })),
    };
  }

  function times(container: HTMLElement, id: string) {
    const row = container.querySelector(`[data-thread-id="${id}"]`)!;
    return {
      shown: [...row.querySelectorAll("time")].map((time) => time.textContent),
      freshest: row.querySelector("[data-freshest]") !== null,
    };
  }

  it("when the branch is drawn, then the root shows both times and is marked as the freshest", async () => {
    const view = renderPanel(() => reusedRoot(3));
    await view.findByRole("link", { name: "Title thr_0" });

    expect(rowIds(view.container)).toEqual(["thr_2", "thr_1", "thr_0"]);
    expect(times(view.container, "thr_0")).toEqual({
      shown: ["Created 3d", "Last active 2h"],
      freshest: true,
    });
    expect(times(view.container, "thr_2")).toEqual({
      shown: ["Created 1d", "Last active 1d"],
      freshest: false,
    });
  });

  it("when a thread is running, then it shows as active now however long ago it started", async () => {
    const graph = reusedRoot(3);
    graph.threads[1] = { ...graph.threads[1]!, status: "active" };
    const view = renderPanel(() => graph);
    await view.findByRole("link", { name: "Title thr_1" });

    expect(times(view.container, "thr_1")).toEqual({
      shown: ["Created 2d", "Last active now"],
      freshest: true,
    });
    expect(times(view.container, "thr_0").freshest).toBe(false);
  });

  it("when the root is below the fold, then the button says how fresh the hidden threads are", async () => {
    const view = renderPanel(() => reusedRoot(15));
    expect(
      await view.findByRole("button", {
        name: "Show 3 older threads, last active 2h",
      }),
    ).toBeTruthy();
  });
});

describe("given a branch longer than one page of rows", () => {
  it("when it is drawn, then only the newest rows show until the rest are asked for", async () => {
    const view = renderPanel(() => longBranch(15));
    const button = await view.findByRole("button", {
      name: "Show 3 older threads",
    });
    expect(rowIds(view.container)).toHaveLength(12);

    fireEvent.click(button);
    expect(rowIds(view.container)).toHaveLength(15);
  });

  it("when the title filter matches an old thread, then the rows reach down to it", async () => {
    const view = renderPanel(() => longBranch(20));
    fireEvent.change(await view.findByRole("searchbox"), {
      target: { value: "thr_2" },
    });

    await vi.waitFor(() => expect(rowIds(view.container).at(-1)).toBe("thr_2"));
  });
});

describe("given the panel opened for one thread", () => {
  it("when the thread is in a long branch, then the whole branch shows with that thread scrolled into view", async () => {
    const view = renderPanel(() => longBranch(15), "thread/thr_1");
    await view.findByRole("link", { name: "Title thr_1" });

    expect(rowIds(view.container)).toHaveLength(15);
    expect(
      view.container
        .querySelector('[aria-current="true"]')
        ?.getAttribute("data-thread-id"),
    ).toBe("thr_1");
    expect(scrolledTo).toEqual(["thr_1"]);

    fireEvent.click(view.getByRole("button", { name: "All branches" }));
    expect(view.inspection.navigateCalls).toEqual([
      { method: "toPluginPanel", path: "graph" },
    ]);
  });

  it("when the thread has no links, then it shows alone", async () => {
    const view = renderPanel(() => SNAPSHOT, "thread/thr_alone");
    await view.findByRole("link", { name: "On its own" });
    expect(rowIds(view.container)).toEqual(["thr_alone"]);
  });

  it("when the thread is unknown, then the panel says so", async () => {
    const view = renderPanel(() => SNAPSHOT, "thread/thr_gone");
    expect(await view.findByText(/not in the graph/)).toBeTruthy();
  });
});

describe("given the graph cannot be loaded", () => {
  it("when the panel opens, then it shows the error", async () => {
    const view = renderPanel(() => {
      throw new Error("history is unavailable");
    });
    expect((await view.findByRole("alert")).textContent).toContain(
      "history is unavailable",
    );
  });
});

describe("given a thread's action menu", () => {
  it("when Show in graph runs, then the panel opens on that thread", () => {
    function Probe() {
      const data = showInGraph.useData!({
        threadIds: ["thr_plan"],
        experimental_threads: [],
      });
      const context = experimental_makeActionContext({
        sdk: useSdk(),
        navigate: useBbNavigate(),
        panel: experimental_useAppPanel(),
      });
      const action = showInGraph.item({
        thread: {
          id: "thr_plan",
          projectId: "proj_a",
          parentThreadId: null,
          parentNotifications: "auto",
          archivedAt: null,
          pinnedAt: null,
          sectionId: null,
          isUnread: false,
          isHidden: false,
          status: "idle",
          environment: null,
        },
        data,
        ...context,
      });
      return (
        <button
          type="button"
          onClick={() =>
            void action?.run?.({ ...context, requestRename: vi.fn() })
          }
        >
          {action?.label}
        </button>
      );
    }
    const view = renderSlot({ component: Probe }, {}, {});
    fireEvent.click(view.getByRole("button", { name: "Show in graph" }));

    expect(view.inspection.navigateCalls).toEqual([
      {
        method: "toPluginPanel",
        path: "graph",
        options: { subPath: "thread/thr_plan" },
      },
    ]);
  });
});
