import { describe, expect, it } from "vitest";
import type { PluginAiServiceStatus } from "@get-bb/plugin-sdk";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import plugin, {
  NEURALWATT_BASE_URL,
  NEURALWATT_DEFAULT_MODEL,
  NEURALWATT_MAX_TOKENS,
  NEURALWATT_MISSING_KEY_MESSAGE,
  createNeuralwattService,
} from "./server.js";

const SIGNAL = new AbortController().signal;

interface CapturedCall {
  url: string;
  init: RequestInit;
}

interface ServiceHarness {
  calls: CapturedCall[];
  complete: (prompt: string) => Promise<string>;
  status: () => Promise<PluginAiServiceStatus>;
}

function completion(content: unknown): Response {
  return new Response(JSON.stringify({ choices: [{ message: { content } }] }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

function serviceWith(
  options: {
    env?: NodeJS.ProcessEnv;
    reply?: () => Response;
  } = {},
): ServiceHarness {
  const calls: CapturedCall[] = [];
  const service = createNeuralwattService({
    env: options.env ?? { NEURALWATT_API_KEY: "nw-key" },
    fetchImpl: (async (input: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(input), init: init ?? {} });
      return options.reply === undefined
        ? completion("Fix the flaky login test")
        : options.reply();
    }) as typeof fetch,
  });
  const { complete, status } = service;
  if (complete === undefined || status === undefined) {
    throw new Error("Neuralwatt did not declare complete and status");
  }
  return {
    calls,
    complete: (prompt) => complete(prompt, { signal: SIGNAL }),
    status,
  };
}

describe("Neuralwatt readiness", () => {
  it("is ready when the environment holds an API key", async () => {
    const { status } = serviceWith();

    await expect(status()).resolves.toEqual({ ready: true });
  });

  it("is not ready and names the missing key when the environment holds none", async () => {
    const { status } = serviceWith({ env: { NEURALWATT_API_KEY: "  " } });

    await expect(status()).resolves.toEqual({
      ready: false,
      message: NEURALWATT_MISSING_KEY_MESSAGE,
    });
  });
});

describe("Neuralwatt titles", () => {
  it("posts the prompt to nw-flash with thinking off and returns the reply", async () => {
    const { calls, complete } = serviceWith();

    await expect(complete("Write a title for this task")).resolves.toBe(
      "Fix the flaky login test",
    );

    expect(calls).toHaveLength(1);
    const [call] = calls;
    expect(call?.url).toBe(`${NEURALWATT_BASE_URL}/chat/completions`);
    expect(call?.init.method).toBe("POST");
    expect(call?.init.signal).toBe(SIGNAL);
    expect(call?.init.headers).toMatchObject({
      authorization: "Bearer nw-key",
      "content-type": "application/json",
    });
    expect(JSON.parse(String(call?.init.body))).toEqual({
      model: NEURALWATT_DEFAULT_MODEL,
      max_tokens: NEURALWATT_MAX_TOKENS,
      reasoning_effort: "none",
      messages: [{ role: "user", content: "Write a title for this task" }],
    });
  });

  it("uses NEURALWATT_MODEL when the environment sets one", async () => {
    const { calls, complete } = serviceWith({
      env: { NEURALWATT_API_KEY: "nw-key", NEURALWATT_MODEL: "nw-flash-flex" },
    });

    await complete("Write a title");

    expect(JSON.parse(String(calls[0]?.init.body))).toMatchObject({
      model: "nw-flash-flex",
    });
  });

  it("refuses to call Neuralwatt without a key", async () => {
    const { calls, complete } = serviceWith({ env: {} });

    await expect(complete("Write a title")).rejects.toThrow(
      NEURALWATT_MISSING_KEY_MESSAGE,
    );
    expect(calls).toEqual([]);
  });
});

describe("Neuralwatt failures", () => {
  it("reports the HTTP status and body when Neuralwatt refuses the request", async () => {
    const { complete } = serviceWith({
      reply: () => new Response("rate limited, retry later", { status: 429 }),
    });

    await expect(complete("Write a title")).rejects.toThrow(
      "Neuralwatt replied 429: rate limited, retry later",
    );
  });

  it("reports an empty reply rather than passing it to bb", async () => {
    const { complete } = serviceWith({ reply: () => completion("   ") });

    await expect(complete("Write a title")).rejects.toThrow(
      `Neuralwatt model ${NEURALWATT_DEFAULT_MODEL} returned no text`,
    );
  });
});

describe("Neuralwatt registration", () => {
  it("registers one service for titles and commit messages", () => {
    const host = createFakePluginHost({ pluginId: "bb--neuralwatt-ai" });

    plugin(host.bb);

    expect(
      host.harness.registrations.aiServiceRegistrations.map((service) => ({
        id: service.id,
        displayName: service.displayName,
        texts: service.complete !== undefined,
        transcribes: service.transcribe !== undefined,
      })),
    ).toEqual([
      {
        id: "neuralwatt",
        displayName: "Neuralwatt",
        texts: true,
        transcribes: false,
      },
    ]);
  });
});
