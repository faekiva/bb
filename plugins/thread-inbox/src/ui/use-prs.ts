import {
  experimental_useRpcQuery as useRpcQuery,
  useRealtime,
  useRpc,
} from "@get-bb/plugin-sdk/app";
import { useCallback, useState } from "react";
import { INBOX_CHANNEL } from "../channels.js";
import { inboxRpcContract } from "../rpc.js";
import type {
  PrAction,
  PrActionOutput,
  PrEntry,
  PrProblem,
} from "./types.js";

const NO_ENTRIES: readonly PrEntry[] = [];
const NO_PROBLEMS: readonly PrProblem[] = [];

export interface PrActionSource {
  entryFor(itemId: string): PrEntry | undefined;
  press(itemId: string, action: PrAction): Promise<PrActionOutput>;
}

export function prActionSource(
  pullRequests: readonly PrEntry[],
  press: (itemId: string, action: PrAction) => Promise<PrActionOutput>,
): PrActionSource {
  const byItem = new Map(pullRequests.map((entry) => [entry.itemId, entry]));
  return {
    entryFor: (itemId) => byItem.get(itemId),
    press,
  };
}

export interface PrsSnapshot {
  status: "loading" | "error" | "ready";
  pullRequests: readonly PrEntry[];
  problems: readonly PrProblem[];
  error: string | null;
  refreshing: boolean;
  refresh: () => void;
  press: (itemId: string, action: PrAction) => Promise<PrActionOutput>;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

interface Listed {
  readonly pullRequests: readonly PrEntry[];
  readonly problems: readonly PrProblem[];
}

export function usePrs(): PrsSnapshot {
  const rpc = useRpc<typeof inboxRpcContract>();
  const query = useRpcQuery({
    contract: inboxRpcContract,
    method: "prs_list",
    input: {},
  });
  const [fresh, setFresh] = useState<Listed | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [manualError, setManualError] = useState<string | null>(null);

  useRealtime(INBOX_CHANNEL, () => {
    void query.refetch();
  });

  const refresh = useCallback(() => {
    setRefreshing(true);
    setManualError(null);
    void rpc.call("prs_list", { refresh: true }).then(
      (result) => {
        setFresh({
          pullRequests: result.pullRequests,
          problems: result.problems,
        });
        setRefreshing(false);
      },
      (error: unknown) => {
        setManualError(messageOf(error));
        setRefreshing(false);
      },
    );
  }, [rpc]);

  const press = useCallback(
    async (itemId: string, action: PrAction) => {
      const started = await rpc.call("pr_action", { itemId, action });
      return started;
    },
    [rpc],
  );

  const error = manualError ?? (query.error === null ? null : messageOf(query.error));
  const data = fresh ?? query.data;
  const status =
    error !== null ? "error" : data === undefined ? "loading" : "ready";

  return {
    status,
    pullRequests: data?.pullRequests ?? NO_ENTRIES,
    problems: data?.problems ?? NO_PROBLEMS,
    error,
    refreshing,
    refresh,
    press,
  };
}
