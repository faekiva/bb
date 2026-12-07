import { errorMessage } from "../errors.js";
import type { ModelClient } from "../model/client.js";
import type { ExtractionModels } from "../settings.js";
import {
  buildHeldPrompt,
  type HeldPromptThread,
  parseHeldReasons,
} from "./prompts.js";

const DEFAULT_BATCH_SIZE = 6;

export interface HeldReasonWriter {
  reasons(
    inputs: readonly HeldPromptThread[],
  ): Promise<Map<string, string>>;
}

export interface HeldReasonDeps {
  model: ModelClient;
  models: () => Promise<ExtractionModels>;
  log?: { warn(message: string): void };
  batchSize?: number;
}

export function createModelHeldReasons({
  model,
  models,
  log,
  batchSize = DEFAULT_BATCH_SIZE,
}: HeldReasonDeps): HeldReasonWriter {
  return {
    async reasons(inputs) {
      const reasons = new Map<string, string>();
      if (inputs.length === 0) return reasons;
      const { unfocused } = await models();

      for (let start = 0; start < inputs.length; start += batchSize) {
        const batch = inputs.slice(start, start + batchSize);
        const projectId = batch[0]?.facts.thread.projectId ?? "";
        let raw: string;
        try {
          raw = await model.complete({
            model: unfocused,
            projectId,
            prompt: buildHeldPrompt({ threads: batch }),
          });
        } catch (error: unknown) {
          log?.warn(
            `thread-inbox could not describe ${String(batch.length)} held threads: ${errorMessage(error)}`,
          );
          continue;
        }
        for (const [threadId, reason] of parseHeldReasons(raw)) {
          reasons.set(threadId, reason);
        }
      }
      return reasons;
    },
  };
}
