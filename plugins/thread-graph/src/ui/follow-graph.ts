import {
  experimental_useAppPanel as useAppPanel,
  type ExperimentalThreadTabProps,
} from "@get-bb/plugin-sdk/app";
import { useEffect } from "react";

const RETRY_MS = 50;
const MAX_ATTEMPTS = 40;

export const GRAPH_TAB = {
  id: "graph",
  context: { kind: "thread" },
  availability: "fixed",
} as const;

let followedThreadId: string | null = null;

export function followGraphTo(threadId: string): void {
  followedThreadId = threadId;
}

export function useFollowGraph({
  threadId,
}: Pick<ExperimentalThreadTabProps, "threadId">): boolean {
  const panel = useAppPanel();
  useEffect(() => {
    if (followedThreadId !== threadId) return;
    let attempts = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const open = () => {
      timer = null;
      attempts += 1;
      if (panel.openTab({ tab: GRAPH_TAB }) || attempts >= MAX_ATTEMPTS) {
        followedThreadId = null;
        return;
      }
      timer = setTimeout(open, RETRY_MS);
    };
    timer = setTimeout(open, 0);
    return () => {
      if (timer !== null) clearTimeout(timer);
    };
  }, [panel, threadId]);
  return true;
}
