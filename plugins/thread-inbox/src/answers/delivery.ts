import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { AnswerDelivery } from "./queue.js";

export function createSdkAnswerDelivery(
  bb: Pick<BbPluginApi, "sdk">,
): AnswerDelivery {
  return {
    async steerThread({ threadId, text }) {
      await bb.sdk.threads.send({
        threadId,
        input: [{ type: "text", text, mentions: [] }],
        mode: "steer-if-active",
      });
    },

    async startChild({ threadId, text }) {
      const child = await bb.sdk.threads.fork({
        sourceThreadId: threadId,
        input: [{ type: "text", text, mentions: [] }],
      });
      return { childThreadId: child.id };
    },
  };
}
