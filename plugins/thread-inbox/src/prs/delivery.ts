import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { PrChildStarter } from "./actions.js";

export function createSdkPrChildStarter(
  bb: Pick<BbPluginApi, "sdk">,
): PrChildStarter {
  return {
    async startChild({ threadId, text }) {
      const child = await bb.sdk.threads.fork({
        sourceThreadId: threadId,
        input: [{ type: "text", text, mentions: [] }],
      });
      return { childThreadId: child.id };
    },
  };
}
