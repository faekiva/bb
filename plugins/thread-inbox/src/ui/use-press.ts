import { useRpc } from "@get-bb/plugin-sdk/app";
import { useCallback, useMemo, useState } from "react";
import { inboxRpcContract } from "../rpc.js";
import type { ThreadPressAction } from "./types.js";

export interface ThreadActions {
  press(threadId: string, action: ThreadPressAction): Promise<void>;
  pending(threadId: string, action: ThreadPressAction): boolean;
  error: string | null;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function useThreadActions(refresh: () => void): ThreadActions {
  const rpc = useRpc<typeof inboxRpcContract>();
  const [running, setRunning] = useState<readonly string[]>([]);
  const [error, setError] = useState<string | null>(null);

  const press = useCallback(
    async (threadId: string, action: ThreadPressAction) => {
      const key = `${threadId}\u0000${action}`;
      setRunning((current) => [...current, key]);
      setError(null);
      try {
        await rpc.call("thread_press", { threadId, action });
        refresh();
      } catch (failure: unknown) {
        setError(messageOf(failure));
      } finally {
        setRunning((current) => current.filter((entry) => entry !== key));
      }
    },
    [refresh, rpc],
  );

  return useMemo(
    () => ({
      press,
      pending: (threadId, action) =>
        running.includes(`${threadId}\u0000${action}`),
      error,
    }),
    [error, press, running],
  );
}
