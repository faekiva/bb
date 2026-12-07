import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { errorMessage } from "../errors.js";

export interface VerifierRequest {
  threadId: string;
  itemId: string;
  title: string;
  prompt: string;
}

export interface VerifierThreads {
  check(request: VerifierRequest): Promise<string>;
}

export interface VerifierThreadOptions {
  model?: () => Promise<string | undefined>;
  timeoutMs?: number;
}

export const VERIFIER_PURPOSE = "thread-inbox-verification";

export function createSdkVerifierThreads(
  bb: Pick<BbPluginApi, "sdk" | "log">,
  options: VerifierThreadOptions = {},
): VerifierThreads {
  const timeoutMs = options.timeoutMs ?? 120_000;

  return {
    async check({ threadId, itemId, title, prompt }) {
      const sdk = bb.sdk;
      const model = await options.model?.();
      const { projectId } = await sdk.threads.get({ threadId });
      const worker = await sdk.threads.spawn({
        projectId,
        prompt,
        title,
        ...(model === undefined ? {} : { model }),
        visibility: "hidden",
        environment: { type: "project-default" },
        pluginMetadata: {
          purpose: VERIFIER_PURPOSE,
          itemId,
          itemThreadId: threadId,
        },
      });

      try {
        await sdk.threads.wait({
          threadId: worker.id,
          status: "idle",
          timeoutMs,
        });
        const { output } = await sdk.threads.output({ threadId: worker.id });
        return output ?? "";
      } finally {
        await sdk.threads
          .archive({ threadId: worker.id })
          .catch((error: unknown) => {
            bb.log.warn(
              `could not archive verifier thread ${worker.id}: ${errorMessage(error)}`,
            );
          });
        await sdk.threads
          .stop({ threadId: worker.id })
          .catch((error: unknown) => {
            bb.log.warn(
              `could not stop verifier thread ${worker.id}: ${errorMessage(error)}`,
            );
          });
      }
    },
  };
}
