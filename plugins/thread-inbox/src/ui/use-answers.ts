import { useRpc } from "@get-bb/plugin-sdk/app";
import { useCallback, useMemo } from "react";
import { inboxRpcContract } from "../rpc.js";
import type { AnswerRoute, PendingAnswer } from "./types.js";

export interface AnswerPress {
  itemId: string;
  text: string;
  route: AnswerRoute;
}

export interface AnswerActions {
  pendingFor(itemId: string): PendingAnswer | undefined;
  press(press: AnswerPress): Promise<void>;
  undo(itemId: string): Promise<boolean>;
}

export function useAnswerActions(
  pending: readonly PendingAnswer[],
  refresh: () => void,
): AnswerActions {
  const rpc = useRpc<typeof inboxRpcContract>();

  const press = useCallback(
    async (input: AnswerPress) => {
      await rpc.call("answer_send", input);
      refresh();
    },
    [refresh, rpc],
  );

  const undo = useCallback(
    async (itemId: string) => {
      const { undone } = await rpc.call("answer_undo", { itemId });
      refresh();
      return undone;
    },
    [refresh, rpc],
  );

  return useMemo(
    () => ({
      pendingFor: (itemId) =>
        pending.find((answer) => answer.itemId === itemId),
      press,
      undo,
    }),
    [pending, press, undo],
  );
}
