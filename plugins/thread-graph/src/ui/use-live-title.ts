import { experimental_useThread as useThread } from "@get-bb/plugin-sdk/app";
import type { GraphThread } from "../graph.js";

export function useLiveTitle(thread: GraphThread, watch: boolean): string {
  const live = useThread(watch || !thread.archived ? thread.id : "");
  return live.thread?.title ?? thread.title;
}
