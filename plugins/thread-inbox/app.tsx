import {
  definePluginApp,
  useBbContext,
  useRealtimeConnectionState,
  useRpc,
} from "@get-bb/plugin-sdk/app";
import { useEffect, useState } from "react";
import type { inboxRpcContract } from "./src/rpc.js";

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
});
