import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { BackfillThread, ThreadSource } from "./lifecycle/backfill.js";

const PAGE_SIZE = 100;

export function createSdkThreadSource(
  bb: Pick<BbPluginApi, "sdk">,
  pluginId: string,
): ThreadSource {
  return {
    async listOpenThreads(): Promise<BackfillThread[]> {
      const found: BackfillThread[] = [];
      for (let offset = 0; ; offset += PAGE_SIZE) {
        const page = await bb.sdk.threads.list({
          archived: false,
          includeHidden: false,
          limit: PAGE_SIZE,
          offset,
        });
        for (const thread of page) {
          if (thread.originPluginId === pluginId) continue;
          found.push({
            id: thread.id,
            projectId: thread.projectId,
            title: thread.title,
          });
        }
        if (page.length < PAGE_SIZE) return found;
      }
    },

    async latestReply(threadId: string): Promise<string | null> {
      const { output } = await bb.sdk.threads.output({ threadId });
      return output;
    },
  };
}
