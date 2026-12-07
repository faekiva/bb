import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { errorMessage } from "../errors.js";
import { type PendingPicker, parsePicker } from "./picker.js";

export interface PickerSource {
  pending(threadId: string): Promise<PendingPicker[] | null>;
  read(
    threadId: string,
    interactionId: string,
  ): Promise<PendingPicker | undefined>;
}

export function createSdkPickerSource(
  bb: Pick<BbPluginApi, "sdk" | "log">,
): PickerSource {
  const sdk = bb.sdk;

  return {
    async pending(threadId) {
      try {
        const pending = await sdk.threads.interactions.list({ threadId });
        return pending.flatMap((interaction) => {
          const picker = parsePicker(interaction);
          return picker === undefined ? [] : [picker];
        });
      } catch (error: unknown) {
        bb.log.warn(
          `thread-inbox could not read ${threadId}'s pending questions: ${errorMessage(error)}`,
        );
        return null;
      }
    },

    async read(threadId, interactionId) {
      try {
        return parsePicker(
          await sdk.threads.interactions.get({ threadId, interactionId }),
        );
      } catch (error: unknown) {
        bb.log.warn(
          `thread-inbox could not read question ${interactionId} on ${threadId}: ${errorMessage(error)}`,
        );
        return undefined;
      }
    },
  };
}
