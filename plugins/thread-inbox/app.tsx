import {
  definePluginApp,
  useBbContext,
  useRealtimeConnectionState,
  useRpc,
} from "@get-bb/plugin-sdk/app";
import { useEffect, useState } from "react";
import type { inboxRpcContract } from "./src/rpc.js";
import { InboxPanel } from "./src/surfaces/inbox-panel.js";
import { InboxSidebar } from "./src/surfaces/inbox-sidebar.js";
import { PANEL_PATH } from "./src/ui/route.js";
import { useInboxBadge } from "./src/ui/use-inbox.js";

function newWindowId(): string {
  return `window-${Math.random().toString(36).slice(2, 10)}-${Date.now().toString(36)}`;
}

function FocusReporter() {
  const rpc = useRpc<typeof inboxRpcContract>();
  const { threadId } = useBbContext();
  const connection = useRealtimeConnectionState();
  const [windowId] = useState(newWindowId);
  const shown = connection === "connected" ? threadId : null;

  useEffect(() => {
    void rpc.call("focus_report", { windowId, threadId: shown });
  }, [rpc, windowId, shown]);

  useEffect(
    () => () => {
      void rpc.call("focus_report", { windowId, threadId: null });
    },
    [rpc, windowId],
  );

  return null;
}

export default definePluginApp((app) => {
  app.slots.experimental_appOverlay({
    id: "focus-reporter",
    component: FocusReporter,
  });

  app.slots.navPanel({
    id: "inbox",
    title: "Inbox",
    icon: "MailOpen",
    path: PANEL_PATH,
    component: InboxPanel,
    experimental_sidebar: InboxSidebar,
    experimental_useBadge: useInboxBadge,
  });
});
