import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { displayTitle } from "../read/inbox-threads.js";
import type { ThreadTitles } from "./filer.js";

export function createSdkThreadTitles(
  bb: Pick<BbPluginApi, "sdk">,
): ThreadTitles {
  return {
    async title(threadId: string): Promise<string> {
      const thread = await bb.sdk.threads.get({ threadId });
      return displayTitle(thread);
    },
  };
}
