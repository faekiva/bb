// @vitest-environment jsdom
import { cleanup, fireEvent, within } from "@testing-library/react";
import { makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import {
  loadPluginApp,
  renderSlot,
  type PluginSdkTestFakes,
} from "@get-bb/plugin-sdk/testing/app";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { threadGraphRpcContract, type GraphSnapshot } from "../src/rpc.js";
import { resetBranchFilter } from "../src/ui/use-branch-filter.js";
import { link, thread } from "./fixtures.js";

const app = await loadPluginApp(() => import("../app.js"));
const panel = app.navPanels[0]!;
const graphTab = app.tabs.find(({ id }) => id === "graph")!;

beforeEach(() => {
  Element.prototype.scrollIntoView = () => {};
});

afterEach(() => {
  cleanup();
  resetBranchFilter();
  vi.restoreAllMocks();
});

const SNAPSHOT: GraphSnapshot = {
  threads: [
    thread("thr_old", 1, { title: "Archived one", archived: true }),
    thread("thr_open", 2, { title: "Open one" }),
  ],
  links: [link("thr_old", "thr_open", "handoff")],
  projects: [],
  mentionsPending: false,
};

function server({
  environment = "ready",
  restorable = false,
}: { environment?: "ready" | "destroyed"; restorable?: boolean } = {}) {
  const unarchive = vi.fn(async () => {});
  const restoreEnvironment = vi.fn(async () => makeThreadResponse());
  const sdk = {
    threads: {
      get: async ({ threadId }: { threadId: string }) =>
        makeThreadResponse({
          id: threadId,
          environmentId: "env_1",
          canRestoreEnvironment: restorable,
        }),
      unarchive,
      restoreEnvironment,
    },
    environments: { get: async () => ({ status: environment }) },
  } as unknown as PluginSdkTestFakes;
  return { sdk, unarchive, restoreEnvironment };
}

async function openMenu(
  title: string,
  sdk: PluginSdkTestFakes,
  snapshot = SNAPSHOT,
) {
  const view = renderSlot(
    panel,
    { subPath: "" },
    {
      experimental_rpcContract: threadGraphRpcContract,
      rpc: { graph: () => snapshot, lastGraph: () => null },
      sdk,
    },
  );
  fireEvent.contextMenu(await view.findByRole("link", { name: title }));
  await view.findByRole("menu", { name: "Thread actions" });
  return view;
}

describe("given an open thread", () => {
  it("when Archive is chosen, then bb's archive flow runs for it", async () => {
    const { sdk } = server();
    const view = await openMenu("Open one", sdk);
    expect(view.queryByRole("menuitem", { name: /Restore/ })).toBeNull();

    fireEvent.click(view.getByRole("menuitem", { name: "Archive" }));

    await vi.waitFor(() =>
      expect(view.inspection.experimental_threadRequestCalls).toEqual([
        { method: "requestArchive", threadIds: ["thr_open"] },
      ]),
    );
  });

  it("when its environment is gone, then it can be restored without unarchiving", async () => {
    const { sdk, unarchive, restoreEnvironment } = server({
      environment: "destroyed",
      restorable: true,
    });
    const view = await openMenu("Open one", sdk);

    fireEvent.click(
      await view.findByRole("menuitem", { name: "Restore environment" }),
    );

    await vi.waitFor(() =>
      expect(restoreEnvironment).toHaveBeenCalledWith({ threadId: "thr_open" }),
    );
    expect(unarchive).not.toHaveBeenCalled();
  });
});

describe("given an archived thread", () => {
  it("when its environment is gone, then Restore unarchives it and restores the environment", async () => {
    const { sdk, unarchive, restoreEnvironment } = server({
      environment: "destroyed",
      restorable: true,
    });
    const view = await openMenu("Archived one", sdk);
    expect(view.queryByRole("menuitem", { name: "Archive" })).toBeNull();

    fireEvent.click(view.getByRole("menuitem", { name: "Restore" }));

    await vi.waitFor(() =>
      expect(restoreEnvironment).toHaveBeenCalledWith({ threadId: "thr_old" }),
    );
    expect(unarchive).toHaveBeenCalledWith({ threadId: "thr_old" });
    expect(unarchive.mock.invocationCallOrder[0]!).toBeLessThan(
      restoreEnvironment.mock.invocationCallOrder[0]!,
    );
  });

  it("when its environment still exists, then Restore only unarchives it", async () => {
    const warning = vi.spyOn(toast, "warning");
    const { sdk, unarchive, restoreEnvironment } = server();
    const view = await openMenu("Archived one", sdk);

    fireEvent.click(view.getByRole("menuitem", { name: "Restore" }));

    await vi.waitFor(() =>
      expect(view.inspection.sdkCalls.map(({ method }) => method)).toContain(
        "environments.get",
      ),
    );
    expect(unarchive).toHaveBeenCalledOnce();
    expect(restoreEnvironment).not.toHaveBeenCalled();
    expect(warning).not.toHaveBeenCalled();
  });

  it("when its environment is gone for good, then it is unarchived and the user is told", async () => {
    const warning = vi.spyOn(toast, "warning");
    const { sdk, unarchive } = server({ environment: "destroyed" });
    const view = await openMenu("Archived one", sdk);

    fireEvent.click(view.getByRole("menuitem", { name: "Restore" }));

    await vi.waitFor(() =>
      expect(warning).toHaveBeenCalledWith(
        "Thread unarchived, but its environment can't be restored.",
      ),
    );
    expect(unarchive).toHaveBeenCalledOnce();
  });
});

const CHAIN: GraphSnapshot = {
  threads: [
    thread("thr_parent", 1, { title: "Parent" }),
    thread("thr_first", 2, { title: "First" }),
    thread("thr_helper", 3, {
      title: "Helper",
      status: "active",
      archivedWith: ["thr_first"],
    }),
    thread("thr_second", 4, {
      title: "Second",
      archivedWith: ["thr_parent"],
    }),
    thread("thr_later", 5, { title: "Later" }),
  ],
  links: [
    link("thr_first", "thr_second", "handoff"),
    link("thr_first", "thr_helper", "child"),
    link("thr_parent", "thr_second", "child"),
    link("thr_second", "thr_later", "handoff"),
  ],
  projects: [],
  mentionsPending: false,
};

describe("given a thread with open earlier threads", () => {
  it("when they are archived, then a confirmation lists them and the thread and its parent stay open", async () => {
    const { sdk } = server();
    const view = await openMenu("Second", sdk, CHAIN);

    fireEvent.click(
      view.getByRole("menuitem", { name: "Archive 1 earlier thread" }),
    );
    const dialog = await view.findByRole("dialog", {
      name: "Archive 1 earlier thread?",
    });
    expect(dialog.textContent).toContain("also archives 1 child thread");
    expect(dialog.textContent).toContain("stops the current work in 1 thread");
    expect(
      within(dialog)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual(["First", "Helper"]);
    expect(view.inspection.experimental_threadRequestCalls).toEqual([]);

    fireEvent.click(within(dialog).getByRole("button", { name: "Archive" }));
    expect(view.inspection.experimental_threadRequestCalls).toEqual([
      { method: "requestArchive", threadIds: ["thr_first", "thr_helper"] },
    ]);
  });

  it("when the confirmation is cancelled, then nothing is archived", async () => {
    const { sdk } = server();
    const view = await openMenu("Second", sdk, CHAIN);
    fireEvent.click(
      view.getByRole("menuitem", { name: "Archive 1 earlier thread" }),
    );
    fireEvent.click(await view.findByRole("button", { name: "Cancel" }));

    await vi.waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
    expect(view.inspection.experimental_threadRequestCalls).toEqual([]);
  });

  it("when a thread has no open earlier threads, then the item is left out", async () => {
    const { sdk } = server();
    const view = await openMenu("Open one", sdk);
    expect(view.queryByRole("menuitem", { name: /earlier/ })).toBeNull();
  });
});

describe("given any thread", () => {
  it("when it is continued, then a new thread starts from it in the same environment", async () => {
    const { sdk } = server();
    const view = await openMenu("Open one", sdk);
    fireEvent.click(
      view.getByRole("menuitem", { name: "Continue in new thread" }),
    );

    await vi.waitFor(() =>
      expect(view.inspection.navigateCalls).toMatchObject([
        {
          method: "toCompose",
          options: {
            projectId: "proj_a",
            initialPrompt: "Continue from @thread:thr_open ",
            environmentId: "env_1",
          },
        },
      ]),
    );
  });
});

describe("given a branch heading", () => {
  it("when Archive branch is confirmed, then every open thread in it is archived", async () => {
    const { sdk } = server();
    const view = renderSlot(
      panel,
      { subPath: "" },
      {
        experimental_rpcContract: threadGraphRpcContract,
        rpc: { graph: () => SNAPSHOT, lastGraph: () => null },
        sdk,
      },
    );
    fireEvent.contextMenu(
      await view.findByRole("heading", { name: "Archived one" }),
    );
    fireEvent.click(
      await view.findByRole("menuitem", {
        name: "Archive branch (1 open thread)",
      }),
    );
    fireEvent.click(await view.findByRole("button", { name: "Archive" }));

    expect(view.inspection.experimental_threadRequestCalls).toEqual([
      { method: "requestArchive", threadIds: ["thr_open"] },
    ]);
  });
});

describe("given the Graph tab beside a thread", () => {
  function renderTab(threadId: string, snapshot: GraphSnapshot) {
    const branch = vi.fn(() => snapshot);
    const view = renderSlot(
      graphTab as never,
      { threadId, environment: null } as never,
      {
        experimental_rpcContract: threadGraphRpcContract,
        rpc: { branch, lastBranch: () => null },
        sdk: server().sdk,
      },
    );
    return { view, branch };
  }

  it("when it opens, then it shows that thread's branch with the thread marked", async () => {
    const { view, branch } = renderTab("thr_open", SNAPSHOT);
    await view.findByRole("link", { name: "Archived one" });

    expect(branch).toHaveBeenCalledWith({ threadId: "thr_open" });
    expect(
      view.container
        .querySelector('[aria-current="true"]')
        ?.getAttribute("data-thread-id"),
    ).toBe("thr_open");

    fireEvent.click(view.getByRole("button", { name: "Open full graph" }));
    expect(view.inspection.navigateCalls).toEqual([
      {
        method: "toPluginPanel",
        path: "graph",
        options: { subPath: "thread/thr_open" },
      },
    ]);
  });

  it("when another thread is opened from it, then the tab opens beside that thread only", async () => {
    const { view } = renderTab("thr_open", SNAPSHOT);
    fireEvent.click(await view.findByRole("link", { name: "Archived one" }));
    expect(view.inspection.navigateCalls).toEqual([
      { method: "toThread", threadId: "thr_old" },
    ]);

    const opened: string[] = [];
    function renderSurface(threadId: string) {
      function Surface() {
        (graphTab.useVisible as (props: { threadId: string }) => boolean)({
          threadId,
        });
        return null;
      }
      renderSlot(
        { component: Surface },
        {},
        {
          experimental_panel: {
            openTab: ({ tab }) => {
              opened.push(`${threadId}:${tab.id}`);
              return true;
            },
          },
        },
      );
    }
    renderSurface("thr_other");
    renderSurface("thr_old");
    await vi.waitFor(() => expect(opened).toEqual(["thr_old:graph"]));
  });

  it("when the thread has no links, then it says so", async () => {
    const { view } = renderTab("thr_alone", {
      threads: [thread("thr_alone", 1)],
      links: [],
      projects: [],
      mentionsPending: false,
    });
    expect(await view.findByText(/No linked threads yet/)).toBeTruthy();
  });
});
