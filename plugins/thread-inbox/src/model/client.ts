import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { errorMessage } from "../errors.js";

export interface CompletionRequest {
  model: string;
  prompt: string;
  projectId: string;
  signal?: AbortSignal;
}

export interface ModelClient {
  complete(request: CompletionRequest): Promise<string>;
}

export interface ThreadModelClientOptions {
  title?: string;
  timeoutMs?: number;
  purpose?: string;
}

export function createThreadModelClient(
  bb: Pick<BbPluginApi, "sdk" | "log">,
  options: ThreadModelClientOptions = {},
): ModelClient {
  const title = options.title ?? "thread-inbox extraction";
  const timeoutMs = options.timeoutMs ?? 120_000;
  const purpose = options.purpose ?? "thread-inbox-extraction";

  return {
    async complete({ model, prompt, projectId, signal }) {
      const sdk = bb.sdk;
      const worker = await sdk.threads.spawn({
        projectId,
        prompt,
        model,
        title,
        visibility: "hidden",
        environment: { type: "project-default" },
        pluginMetadata: { purpose },
      });

      try {
        await sdk.threads.wait({
          threadId: worker.id,
          status: "idle",
          timeoutMs,
          ...(signal === undefined ? {} : { signal }),
        });
        const { output } = await sdk.threads.output({
          threadId: worker.id,
          ...(signal === undefined ? {} : { signal }),
        });
        return output ?? "";
      } finally {
        await sdk.threads
          .archive({ threadId: worker.id })
          .catch((error: unknown) => {
            bb.log.warn(
              `could not archive extraction worker ${worker.id}: ${errorMessage(error)}`,
            );
          });
        await sdk.threads
          .stop({ threadId: worker.id })
          .catch((error: unknown) => {
            bb.log.warn(
              `could not stop extraction worker ${worker.id}: ${errorMessage(error)}`,
            );
          });
      }
    },
  };
}
