import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createFakePluginHost,
  makeThreadResponse,
} from "@get-bb/plugin-sdk/testing";
import plugin from "./server.js";

const PLUGIN_ID = "context-nudge";
const THREAD_ID = "thread-nudged";
const NOW_MS = Date.parse("2026-08-05T12:00:00.000Z");
const WINDOW = 1_000_000;

interface Usage {
  usedTokens: number;
  modelContextWindow: number;
  estimated: boolean;
}

function usage(usedTokens: number): Usage {
  return { usedTokens, modelContextWindow: WINDOW, estimated: true };
}

interface SendArgs {
  threadId: string;
  mode: string;
  input: { type: string; text?: string; visibility?: string }[];
}

interface Execution {
  model: string;
  reasoningLevel: string;
  permissionMode: string;
  serviceTier: string;
  source: string;
}

interface HostOptions {
  usage?: Usage | null;
  usedTokens?: number;
  send?: (args: SendArgs) => Promise<unknown>;
  settings?: Record<string, string | number | boolean>;
  execution?: Execution | null;
  executionError?: boolean;
  contextGate?: Promise<void>;
}

function createHost(options: HostOptions = {}) {
  const sends: SendArgs[] = [];
  const contextCalls: unknown[][] = [];
  let reported = options.usage === undefined ? usage(210_000) : options.usage;
  const host = createFakePluginHost({
    pluginId: PLUGIN_ID,
    settings: options.settings,
    sdk: {
      threads: {
        get: async (args) => {
          const { threadId } = args as unknown as { threadId: string };
          return makeThreadResponse({ id: threadId });
        },
        context: async (args: unknown) => {
          contextCalls.push([args]);
          await options.contextGate;
          return { usage: reported };
        },
        defaultExecutionOptions: async () => {
          if (options.executionError) {
            throw new Error("execution options unavailable");
          }
          return options.execution === undefined
            ? {
                model: "claude-bridge/claude-opus-5-6",
                reasoningLevel: "high",
                permissionMode: "full",
                serviceTier: "default",
                source: "client/turn/requested",
              }
            : options.execution;
        },
        send: async (args) => {
          const call = args as unknown as SendArgs;
          if (options.send) return options.send(call);
          sends.push(call);
          return { ok: true, delivery: "sent", messageSequence: 7 };
        },
      },
    },
  });
  return Object.assign(host, {
    sends,
    contextCalls,
    setUsage(next: Usage | null) {
      reported = next;
    },
  });
}

function runningThread(
  overrides: Parameters<typeof makeThreadResponse>[0] = {},
) {
  return makeThreadResponse({
    id: THREAD_ID,
    status: "active",
    providerId: "pi",
    environmentId: "env_work",
    ...overrides,
  });
}

async function emitEvents(
  host: ReturnType<typeof createHost>,
  overrides: Parameters<typeof makeThreadResponse>[0] = {},
) {
  await host.harness.behavior.emitThreadEvent("experimental_thread.events", {
    thread: runningThread(overrides),
    sequence: 1,
  });
  await vi.waitFor(() => expect(host.contextCalls.length).toBeGreaterThan(0));
}

describe("context nudge plugin", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW_MS);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("watches running threads and idle transitions, and offers the CLI", async () => {
    const host = createHost();
    await plugin(host.bb);

    expect(
      host.harness.registrations.threadEventHandlers[
        "experimental_thread.events"
      ],
    ).toBe(1);
    expect(host.harness.registrations.threadEventHandlers["thread.idle"]).toBe(
      1,
    );
    expect(
      host.harness.registrations.cli?.commands.map((command) => command.name),
    ).toEqual(["status", "send", "bands"]);
    await host.harness.dispose();
  });

  it("steers an agent-only reminder into a running thread that crossed a band", async () => {
    const host = createHost();
    await plugin(host.bb);

    await emitEvents(host);
    await vi.waitFor(() => expect(host.sends).toHaveLength(1));

    const [send] = host.sends;
    expect(send?.threadId).toBe(THREAD_ID);
    expect(send?.mode).toBe("auto");
    expect(send?.input).toHaveLength(1);
    expect(send?.input[0]?.type).toBe("text");
    expect(send?.input[0]?.visibility).toBe("agent-only");
    expect(send?.input[0]?.text).toContain("21% used");
    expect(send?.input[0]?.text).toContain("Keep a handoff in mind");
    expect(send?.input[0]?.text).toContain(
      'bb thread spawn --provider pi --model claude-bridge/claude-opus-5-6 --reasoning-level high --environment env_work --prompt "Continue from @thread:thread-nudged ..."',
    );
    await host.harness.dispose();
  });

  it("sends each band once and escalates the wording", async () => {
    const host = createHost();
    await plugin(host.bb);

    await emitEvents(host);
    await vi.waitFor(() => expect(host.sends).toHaveLength(1));

    vi.setSystemTime(NOW_MS + 60_000);
    host.setUsage(usage(450_000));
    await emitEvents(host);
    await vi.waitFor(() => expect(host.sends).toHaveLength(2));

    vi.setSystemTime(NOW_MS + 120_000);
    host.setUsage(usage(610_000));
    await emitEvents(host);
    await vi.waitFor(() => expect(host.sends).toHaveLength(3));

    await emitEvents(host);
    await vi.waitFor(() => expect(host.sends.length).toBe(3));

    expect(host.sends[1]?.input[0]?.text).toContain("45% used");
    expect(host.sends[1]?.input[0]?.text).toContain(
      "Write the handoff down now",
    );
    expect(host.sends[2]?.input[0]?.text).toContain("61% used");
    expect(host.sends[2]?.input[0]?.text).toContain("Hand off now");
    await host.harness.dispose();
  });

  it("sends one reminder when the event and idle triggers overlap", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const host = createHost({ contextGate: gate });
    await plugin(host.bb);

    const eventTrigger = host.harness.behavior.emitThreadEvent(
      "experimental_thread.events",
      { thread: runningThread(), sequence: 1 },
    );
    const idleTrigger = host.harness.behavior.emitThreadEvent("thread.idle", {
      thread: makeThreadResponse({ id: THREAD_ID, status: "idle" }),
      lastAssistantText: "done",
    });
    await Promise.all([eventTrigger, idleTrigger]);
    await vi.waitFor(() => expect(host.contextCalls.length).toBeGreaterThan(0));
    release();

    await vi.waitFor(() => expect(host.sends).toHaveLength(1));
    await vi.waitFor(() => expect(host.contextCalls).toHaveLength(2));
    expect(host.sends).toHaveLength(1);
    await host.harness.dispose();
  });

  it("still reminds when execution options cannot be resolved", async () => {
    const host = createHost({ executionError: true });
    await plugin(host.bb);

    await emitEvents(host);
    await vi.waitFor(() => expect(host.sends).toHaveLength(1));
    expect(host.sends[0]?.input[0]?.text).toContain(
      'bb thread spawn --provider pi --environment env_work --prompt "Continue from @thread:thread-nudged ..."',
    );
    await host.harness.dispose();
  });

  it("wakes an idle visible thread instead of waiting for the user", async () => {
    const host = createHost({ usage: usage(410_000) });
    await plugin(host.bb);

    await host.harness.behavior.emitThreadEvent("thread.idle", {
      thread: makeThreadResponse({ id: THREAD_ID, status: "idle" }),
      lastAssistantText: "done",
    });
    await vi.waitFor(() => expect(host.sends).toHaveLength(1));
    expect(host.sends[0]?.mode).toBe("auto");
    await host.harness.dispose();
  });

  it("leaves an idle background thread alone", async () => {
    const host = createHost({ usage: usage(610_000) });
    await plugin(host.bb);

    await host.harness.behavior.emitThreadEvent("thread.idle", {
      thread: makeThreadResponse({
        id: THREAD_ID,
        status: "idle",
        visibility: "hidden",
      }),
      lastAssistantText: null,
    });
    await vi.waitFor(() => expect(host.contextCalls).toHaveLength(0));
    expect(host.sends).toHaveLength(0);
    await host.harness.dispose();
  });

  it("does not push ahead of a message the user already queued", async () => {
    const host = createHost({ usage: usage(610_000) });
    await plugin(host.bb);

    await host.harness.behavior.emitThreadEvent("thread.idle", {
      thread: makeThreadResponse({
        id: THREAD_ID,
        status: "idle",
        queuedMessageCount: 1,
      }),
      lastAssistantText: null,
    });
    await vi.waitFor(() => expect(host.contextCalls).toHaveLength(0));
    expect(host.sends).toHaveLength(0);
    await host.harness.dispose();
  });

  it("stays quiet while the provider reports no usage", async () => {
    const host = createHost({ usage: null });
    await plugin(host.bb);

    await emitEvents(host);
    await vi.waitFor(() => expect(host.contextCalls).toHaveLength(1));
    expect(host.sends).toHaveLength(0);
    await host.harness.dispose();
  });

  it("keeps the band owed when delivery fails", async () => {
    let attempts = 0;
    const host = createHost({
      send: async (args) => {
        attempts += 1;
        if (attempts === 1) throw new Error("thread is not writable");
        host.sends.push(args);
        return { ok: true, delivery: "sent", messageSequence: 8 };
      },
    });
    await plugin(host.bb);

    await emitEvents(host);
    await vi.waitFor(() => expect(attempts).toBe(1));

    vi.setSystemTime(NOW_MS + 60_000);
    await emitEvents(host);
    await vi.waitFor(() => expect(host.sends).toHaveLength(1));
    expect(host.sends[0]?.input[0]?.text).toContain("21% used");
    await host.harness.dispose();
  });

  it("reminds again after a compaction rewinds the window", async () => {
    const host = createHost({ usage: usage(610_000) });
    await plugin(host.bb);

    await emitEvents(host);
    await vi.waitFor(() => expect(host.sends).toHaveLength(1));
    expect(host.sends[0]?.input[0]?.text).toContain("61% used");

    vi.setSystemTime(NOW_MS + 60_000);
    host.setUsage(usage(90_000));
    await emitEvents(host);
    await vi.waitFor(() => expect(host.contextCalls).toHaveLength(2));
    expect(host.sends).toHaveLength(1);

    vi.setSystemTime(NOW_MS + 120_000);
    host.setUsage(usage(250_000));
    await emitEvents(host);
    await vi.waitFor(() => expect(host.sends).toHaveLength(2));
    expect(host.sends[1]?.input[0]?.text).toContain("25% used");
    expect(host.sends[1]?.input[0]?.text).toContain("Keep a handoff in mind");
    await host.harness.dispose();
  });

  it("checks a running thread at most once per sample interval", async () => {
    const host = createHost();
    await plugin(host.bb);

    await emitEvents(host);
    await vi.waitFor(() => expect(host.contextCalls).toHaveLength(1));

    await emitEvents(host);
    expect(host.contextCalls).toHaveLength(1);

    vi.setSystemTime(NOW_MS + 31_000);
    await emitEvents(host);
    await vi.waitFor(() => expect(host.contextCalls).toHaveLength(2));
    await host.harness.dispose();
  });

  it("stops reminding when the setting is turned off", async () => {
    const host = createHost({ settings: { enabled: false } });
    await plugin(host.bb);

    await host.harness.behavior.emitThreadEvent("experimental_thread.events", {
      thread: runningThread(),
      sequence: 1,
    });
    expect(host.contextCalls).toHaveLength(0);
    expect(host.sends).toHaveLength(0);
    await host.harness.dispose();
  });

  it("uses a ladder the user changed in settings", async () => {
    const host = createHost({
      settings: { bands: "50,70" },
      usage: usage(550_000),
    });
    await plugin(host.bb);

    await emitEvents(host);
    await vi.waitFor(() => expect(host.sends).toHaveLength(1));
    expect(host.sends[0]?.input[0]?.text).toContain("55% used");
    expect(host.sends[0]?.input[0]?.text).toContain("Keep a handoff in mind");
    await host.harness.dispose();
  });

  it("reports usage and the owed band over the CLI", async () => {
    const host = createHost();
    await plugin(host.bb);

    const bands = await host.harness.runCli(["bands"]);
    expect(bands.stdout.trim()).toBe("20% / 40% / 60%");

    const status = await host.harness.runCli(["status", THREAD_ID]);
    expect(status.exitCode).toBe(0);
    expect(status.stdout).toContain("21.0% used");
    expect(status.stdout).toContain("Ladder: 20% / 40% / 60%");
    expect(status.stdout).toContain("Reminders sent: none");
    expect(status.stdout).toContain("Due now: 20% band (plan)");
    expect(status.stdout).toContain(
      'Handoff: bb thread spawn --provider test-provider --model claude-bridge/claude-opus-5-6 --reasoning-level high --prompt "Continue from @thread:thread-nudged ..."',
    );

    const other = await host.harness.runCli(["status"]);
    expect(other.exitCode).toBe(2);
    await host.harness.dispose();
  });

  it("delivers a reminder on demand and records the band it covered", async () => {
    const host = createHost({ usage: usage(450_000) });
    await plugin(host.bb);

    const sent = await host.harness.runCli(["send", THREAD_ID]);
    expect(sent.exitCode).toBe(0);
    expect(sent.stdout).toContain("Reminded thread-nudged");
    expect(host.sends).toHaveLength(1);
    expect(host.sends[0]?.input[0]?.text).toContain(
      "Write the handoff down now",
    );

    await emitEvents(host);
    await vi.waitFor(() => expect(host.contextCalls).toHaveLength(2));
    expect(host.sends).toHaveLength(1);
    await host.harness.dispose();
  });

  it("refuses a reminder with no thread named", async () => {
    const host = createHost({ usage: usage(450_000) });
    await plugin(host.bb);

    const sent = await host.harness.runCli(["send"]);
    expect(sent.exitCode).toBe(2);
    expect(sent.stderr).toContain("A thread id is required");
    await host.harness.dispose();
  });

  it("forgets a thread's bands when it is archived", async () => {
    const host = createHost();
    await plugin(host.bb);

    await emitEvents(host);
    await vi.waitFor(() => expect(host.sends).toHaveLength(1));

    await host.harness.behavior.emitThreadEvent("thread.archived", {
      thread: makeThreadResponse({ id: THREAD_ID, status: "idle" }),
    });

    vi.setSystemTime(NOW_MS + 60_000);
    await emitEvents(host);
    await vi.waitFor(() => expect(host.sends).toHaveLength(2));
    expect(host.sends[1]?.input[0]?.text).toContain("21% used");
    await host.harness.dispose();
  });
});
