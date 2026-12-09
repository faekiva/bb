import { useCallback, useEffect, useState } from "react";
import { definePluginApp, useRealtime, useRpc } from "@get-bb/plugin-sdk/app";
import type { rpcContract } from "./server.js";
import { MODE_CHANNEL } from "./server.js";
import { mountThinkingTraceSync } from "./content-script.js";
import {
  getOpenMode,
  setModeWriter,
  setOpenMode,
  toggleOpenMode,
} from "./mode.js";

interface ThinkingTraceMode {
  open: boolean;
  toggle(): void;
}

function useThinkingTraceMode(): ThinkingTraceMode {
  const rpc = useRpc<typeof rpcContract>();
  const [open, setOpen] = useState<boolean>(getOpenMode);

  const read = useCallback(() => {
    void rpc.call("getMode").then(
      (result) => setOpen(result.open),
      () => undefined,
    );
  }, [rpc]);

  useEffect(read, [read]);
  useRealtime(MODE_CHANNEL, read);
  useEffect(() => setOpenMode(open), [open]);

  useEffect(() => {
    setModeWriter((next) => {
      setOpen(next);
      void rpc.call("setMode", { open: next }).catch(read);
    });
    return () => setModeWriter(null);
  }, [rpc, read]);

  return { open, toggle: toggleOpenMode };
}

export default definePluginApp((app) => {
  app.contentScripts.register({
    id: "thinking-traces",
    mount: () => mountThinkingTraceSync(),
  });

  app.slots.experimental_threadAction<ThinkingTraceMode>({
    id: "toggle",
    title: "Thinking traces: show open or fold",
    icon: "AiBrain01",
    group: "3_settings",
    useData: useThinkingTraceMode,
    item: ({ data }) => ({
      label: data.open ? "Fold thinking traces" : "Show thinking traces open",
      icon: "AiBrain01",
      run: data.toggle,
    }),
  });

  app.commands.register({
    id: "toggle",
    title: "Thinking traces: show open or fold",
    defaultShortcut: { key: "t", control: true },
    run: toggleOpenMode,
  });
});
