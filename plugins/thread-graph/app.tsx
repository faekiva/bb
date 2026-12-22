import { definePluginApp, useBbNavigate } from "@get-bb/plugin-sdk/app";
import { useCallback } from "react";
import { GRAPH_TAB, useFollowGraph } from "./src/ui/follow-graph.js";
import { GraphPanel } from "./src/ui/graph-panel.js";
import { GraphTab } from "./src/ui/graph-tab.js";
import { PANEL_PATH, threadSubPath } from "./src/ui/route.js";

function useShowInGraph(): (threadId: string) => void {
  const navigate = useBbNavigate();
  return useCallback(
    (threadId) =>
      navigate.toPluginPanel(PANEL_PATH, { subPath: threadSubPath(threadId) }),
    [navigate],
  );
}

export default definePluginApp((app) => {
  app.slots.navPanel({
    id: "graph",
    title: "Thread graph",
    icon: "GitBranch",
    path: PANEL_PATH,
    component: GraphPanel,
  });

  app.slots.experimental_tab({
    ...GRAPH_TAB,
    title: "Graph",
    icon: "GitBranch",
    component: GraphTab,
    useVisible: useFollowGraph,
  });

  app.slots.experimental_threadAction<(threadId: string) => void>({
    id: "show-in-graph",
    title: "Show in thread graph",
    icon: "GitBranch",
    group: "1_open",
    useData: useShowInGraph,
    item: ({ thread, data }) => ({
      label: "Show in graph",
      icon: "GitBranch",
      run: () => data(thread.id),
    }),
  });
});
