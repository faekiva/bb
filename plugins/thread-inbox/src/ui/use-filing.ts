import { useRpc } from "@get-bb/plugin-sdk/app";
import { useCallback, useMemo } from "react";
import type { FileableDestination } from "../filing/types.js";
import { inboxRpcContract } from "../rpc.js";
import type { FiledFind, FindDestination } from "./types.js";

export interface FilingActions {
  destinationFor(itemId: string): FindDestination | undefined;
  file(itemId: string, destination: FileableDestination): Promise<FiledFind>;
}

export function useFilingActions(
  destinations: readonly { itemId: string; destination: FindDestination }[],
  refresh: () => void,
): FilingActions {
  const rpc = useRpc<typeof inboxRpcContract>();

  const destinationFor = useCallback(
    (itemId: string) =>
      destinations.find((entry) => entry.itemId === itemId)?.destination,
    [destinations],
  );

  const file = useCallback(
    async (itemId: string, destination: FileableDestination) => {
      const { filed } = await rpc.call("find_file", { itemId, destination });
      refresh();
      return filed;
    },
    [refresh, rpc],
  );

  return useMemo(
    () => ({ destinationFor, file }),
    [destinationFor, file],
  );
}
