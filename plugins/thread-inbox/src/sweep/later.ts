import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { errorMessage } from "../errors.js";
import { displayTitle } from "../read/inbox-threads.js";
import type { LaterThread, LaterThreadSearch } from "./facts.js";

const RESULT_LIMIT = 5;

interface SearchEntry {
  thread: {
    id: string;
    title: string | null;
    titleFallback: string | null;
    updatedAt: number;
  };
}

export function createSdkLaterThreads(
  bb: Pick<BbPluginApi, "sdk" | "log">,
): LaterThreadSearch {
  return {
    async search(query): Promise<LaterThread[]> {
      try {
        const found = await bb.sdk.threads.search({
          query,
          limitPerGroup: RESULT_LIMIT,
        });
        const entries = [
          ...found.active.results,
          ...found.archived.results,
        ] as readonly SearchEntry[];
        return entries.map((entry) => ({
          threadId: entry.thread.id,
          title: displayTitle(entry.thread),
          at: new Date(entry.thread.updatedAt).toISOString(),
        }));
      } catch (error: unknown) {
        bb.log.warn(
          `thread-inbox could not search threads for ${JSON.stringify(query)}: ${errorMessage(error)}`,
        );
        return [];
      }
    },
  };
}
