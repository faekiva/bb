import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { errorMessage } from "../errors.js";

export interface VerifierRequest {
  threadId: string;
  itemId: string;
  title: string;
  prompt: string;
}

export interface VerifierThreads {
  readonly timeoutMs: number;
  check(request: VerifierRequest): Promise<string>;
}

export interface VerifierThreadOptions {
  model?: () => Promise<string | undefined>;
  timeoutMs?: number;
}

export const VERIFIER_PURPOSE = "thread-inbox-verification";

export const DEFAULT_VERIFIER_TIMEOUT_MS = 600_000;

const MAX_PARTIAL_CHARS = 400;
const RETRY_PENDING = /a retry is (?:scheduled|waiting)/u;

export class VerifierTimeoutError extends Error {
  readonly timeoutMs: number;
  readonly partial: string;
  readonly retryPending: boolean;

  constructor(args: {
    timeoutMs: number;
    partial: string;
    retryPending: boolean;
  }) {
    const stopped = `the checker was still working after ${windowText(
      args.timeoutMs,
    )}; it was stopped`;
    super(
      args.partial === ""
        ? stopped
        : `${stopped}, and had said: ${args.partial}`,
    );
    this.name = "VerifierTimeoutError";
    this.timeoutMs = args.timeoutMs;
    this.partial = args.partial;
    this.retryPending = args.retryPending;
  }
}

export function isVerifierTimeout(
  error: unknown,
): error is VerifierTimeoutError {
  return error instanceof VerifierTimeoutError;
}

export function windowText(timeoutMs: number): string {
  const minutes = Math.floor(timeoutMs / 60_000);
  return minutes < 1 ? "less than a minute" : `${String(minutes)} min`;
}

function threadWaitTimedOut(error: unknown): error is Error {
  return error instanceof Error && error.name === "ThreadWaitTimeoutError";
}

function tail(text: string): string {
  const trimmed = text.trim();
  if (trimmed.length <= MAX_PARTIAL_CHARS) return trimmed;
  return `…${trimmed.slice(-MAX_PARTIAL_CHARS)}`;
}

export function createSdkVerifierThreads(
  bb: Pick<BbPluginApi, "sdk" | "log">,
  options: VerifierThreadOptions = {},
): VerifierThreads {
  const timeoutMs = options.timeoutMs ?? DEFAULT_VERIFIER_TIMEOUT_MS;

  return {
    timeoutMs,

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
        try {
          await sdk.threads.wait({
            threadId: worker.id,
            status: "idle",
            timeoutMs,
          });
        } catch (error: unknown) {
          if (!threadWaitTimedOut(error)) throw error;
          throw new VerifierTimeoutError({
            timeoutMs,
            partial: tail(await partialOutput(sdk, worker.id)),
            retryPending: RETRY_PENDING.test(error.message),
          });
        }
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

async function partialOutput(
  sdk: Pick<BbPluginApi["sdk"], "threads">,
  threadId: string,
): Promise<string> {
  const { output } = await sdk.threads.output({ threadId }).catch(() => ({
    output: null,
  }));
  return output ?? "";
}
