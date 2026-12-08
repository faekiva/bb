import {
  createFakePluginHost,
  makeThreadResponse,
} from "@get-bb/plugin-sdk/testing";
import { describe, expect, it } from "vitest";
import {
  createSdkVerifierThreads,
  DEFAULT_VERIFIER_TIMEOUT_MS,
  isVerifierTimeout,
} from "../src/verification/threads.js";

const WORKER = "thr-verifier-1";

interface Options {
  finishesAfterMs: number;
  reply?: string;
  partial?: string;
  retryPending?: boolean;
  timeoutMs?: number;
}

function bench(options: Options) {
  const waits: { threadId: string; timeoutMs: number | undefined }[] = [];
  const archived: string[] = [];
  const stopped: string[] = [];
  let timedOut = false;

  const host = createFakePluginHost({
    pluginId: "thread-inbox",
    sdk: {
      threads: {
        get: async ({ threadId }: { threadId: string }) =>
          makeThreadResponse({ id: threadId, projectId: "proj-1" }),
        spawn: async () => ({ id: WORKER }),
        wait: async ({
          threadId,
          timeoutMs,
        }: {
          threadId: string;
          timeoutMs?: number;
        }) => {
          waits.push({ threadId, timeoutMs });
          if (options.finishesAfterMs > (timeoutMs ?? 0)) {
            timedOut = true;
            const pending =
              options.retryPending === true
                ? " It failed and a retry is scheduled for 2026-12-08T00:30:00.000Z; wait again to follow it."
                : "";
            const error = new Error(
              `Timed out waiting for thread ${threadId} to reach status idle.${pending}`,
            );
            error.name = "ThreadWaitTimeoutError";
            throw error;
          }
          return {
            matched: true,
            target: { kind: "status" },
            thread: makeThreadResponse({ id: threadId, status: "idle" }),
            threadId,
          };
        },
        output: async () => ({
          output: timedOut ? (options.partial ?? null) : (options.reply ?? null),
        }),
        archive: async ({ threadId }: { threadId: string }) => {
          archived.push(threadId);
          return {};
        },
        stop: async ({ threadId }: { threadId: string }) => {
          stopped.push(threadId);
          return {};
        },
        list: async () => [],
      },
    },
  });
  const threads = createSdkVerifierThreads(host.bb, {
    ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
  });

  return {
    threads,
    host,
    waits,
    archived,
    stopped,
    request: {
      threadId: "thr-1",
      itemId: "item-1",
      title: "Check the staging health URL",
      prompt: "Does the staging health URL answer 503?",
    },
  };
}

describe("given a verifier thread that needs longer than two minutes", () => {
  it("then it is left to finish and its verdict comes back", async () => {
    const reply = JSON.stringify({
      verdict: "verified",
      evidence: "Loaded https://example.test/health: 503 as reported.",
    });
    const fake = bench({ finishesAfterMs: 150_000, reply });

    expect(await fake.threads.check(fake.request)).toBe(reply);
    expect(fake.waits).toEqual([
      { threadId: WORKER, timeoutMs: DEFAULT_VERIFIER_TIMEOUT_MS },
    ]);
    expect(DEFAULT_VERIFIER_TIMEOUT_MS).toBeGreaterThanOrEqual(600_000);
    expect(fake.archived).toEqual([WORKER]);
    expect(fake.stopped).toEqual([WORKER]);
    expect(fake.host.harness.logEntries).toEqual([]);
  });
});

describe("given a verifier thread that never finishes", () => {
  it("then it is stopped at the deadline and the words it managed are kept", async () => {
    const fake = bench({
      finishesAfterMs: Number.POSITIVE_INFINITY,
      partial: "I loaded the page and it took a while; the third attempt is still pending.",
    });

    const thrown = await fake.threads
      .check(fake.request)
      .then(() => null, (error: unknown) => error);

    expect(isVerifierTimeout(thrown)).toBe(true);
    if (!isVerifierTimeout(thrown)) throw new Error("expected a verifier timeout");
    expect(thrown.timeoutMs).toBe(DEFAULT_VERIFIER_TIMEOUT_MS);
    expect(thrown.retryPending).toBe(false);
    expect(thrown.partial).toContain("the third attempt is still pending");
    expect(thrown.message).toContain("still working after 10 min");
    expect(fake.archived).toEqual([WORKER]);
    expect(fake.stopped).toEqual([WORKER]);
  });

  it("then a provider retry that is waiting to send is not read as a lost window", async () => {
    const fake = bench({
      finishesAfterMs: Number.POSITIVE_INFINITY,
      retryPending: true,
    });

    const thrown = await fake.threads
      .check(fake.request)
      .then(() => null, (error: unknown) => error);

    expect(isVerifierTimeout(thrown)).toBe(true);
    if (!isVerifierTimeout(thrown)) throw new Error("expected a verifier timeout");
    expect(thrown.retryPending).toBe(true);
    expect(thrown.partial).toBe("");
  });

  it("then a window the plugin asked for is the one the verifier gets", async () => {
    const fake = bench({ finishesAfterMs: 45_000, timeoutMs: 30_000 });

    const thrown = await fake.threads
      .check(fake.request)
      .then(() => null, (error: unknown) => error);

    expect(fake.waits).toEqual([{ threadId: WORKER, timeoutMs: 30_000 }]);
    expect(isVerifierTimeout(thrown)).toBe(true);
    if (!isVerifierTimeout(thrown)) throw new Error("expected a verifier timeout");
    expect(thrown.message).toContain("less than a minute");
  });
});
