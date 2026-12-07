import {
  createFakePluginHost,
  makeThreadResponse,
} from "@get-bb/plugin-sdk/testing";
import { afterEach, describe, expect, it } from "vitest";
import plugin from "../server.js";
import type { Item } from "../src/store/types.js";
import { modelJson, SIX_KINDS_REPLY } from "./fixtures.js";

interface HostOptions {
  modelReplies: string[];
  pushChannels?: string[];
  pushError?: string;
}

interface PushedNotification {
  title?: string;
  body?: string;
  threadId?: string;
}

function pushedRequests(calls: unknown[][]): {
  pluginId?: string;
  method?: string;
  input?: PushedNotification;
}[] {
  return calls.map(
    (args) =>
      (args[0] ?? {}) as {
        pluginId?: string;
        method?: string;
        input?: PushedNotification;
      },
  );
}

const itemsOf = (result: unknown) => (result as { items: Item[] }).items;

describe("given the plugin loaded into a fake bb host with a push boundary", () => {
  const hosts: ReturnType<typeof createFakePluginHost>[] = [];
  let workers = 0;

  const load = async (options: HostOptions) => {
    const modelReplies = [...options.modelReplies];
    const host = createFakePluginHost({
      pluginId: "thread-inbox",
      sdk: {
        threads: {
          spawn: async () => ({ id: `thr-worker-${++workers}` }),
          wait: async () => ({
            matched: true,
            target: { kind: "status" },
            thread: makeThreadResponse({ id: "thr-worker", status: "idle" }),
            threadId: "thr-worker",
          }),
          output: async () => ({ output: modelReplies.shift() ?? null }),
          archive: async () => ({}),
          stop: async () => ({}),
          list: async () => [],
        },
        plugins: {
          callRpc: async () => {
            if (options.pushError !== undefined) {
              throw new Error(options.pushError);
            }
            return { ok: true, channels: options.pushChannels ?? ["mobile"] };
          },
        },
      },
    });
    hosts.push(host);
    await plugin(host.bb);
    return host;
  };

  afterEach(async () => {
    for (const host of hosts.splice(0)) await host.harness.lifecycle.dispose();
  });

  it("then a thread going idle pushes exactly its blocking ask and your-task, and nothing for the offer, find, status or pull request", async () => {
    const { harness } = await load({ modelReplies: [SIX_KINDS_REPLY] });

    await harness.behavior.emitThreadEvent("thread.idle", {
      thread: makeThreadResponse({
        id: "thr-1",
        title: "Migrate the store",
        status: "idle",
      }),
      lastAssistantText:
        "I can't continue the migration until you choose a database name.",
    });

    const pushes = pushedRequests(
      harness.inspection.sdk.callsTo("plugins.callRpc"),
    );
    expect(pushes).toHaveLength(2);
    expect(pushes.every((push) => push.pluginId === "push-notifications")).toBe(
      true,
    );
    expect(pushes.every((push) => push.method === "notifications.send")).toBe(
      true,
    );
    expect(pushes.map((push) => push.input)).toEqual([
      {
        title: "Blocked: Migrate the store",
        body: "Which database should the migration target?",
        threadId: "thr-1",
      },
      {
        title: "Your task: Migrate the store",
        body: "Create a read-only database token.",
        threadId: "thr-1",
      },
    ]);
    expect(
      itemsOf(await harness.behavior.callRpc("items_list", { status: "all" })),
    ).toHaveLength(6);
  });

  it("then the same reply extracted twice sends the two pushes once", async () => {
    const { harness } = await load({
      modelReplies: [SIX_KINDS_REPLY, SIX_KINDS_REPLY],
    });
    const idle = {
      thread: makeThreadResponse({ id: "thr-1", title: "Migrate the store" }),
      lastAssistantText: "Where should the migration point?",
    };

    await harness.behavior.emitThreadEvent("thread.idle", idle);
    await harness.behavior.emitThreadEvent("thread.idle", idle);

    expect(
      harness.inspection.sdk.callsTo("plugins.callRpc"),
    ).toHaveLength(2);
    expect(
      itemsOf(await harness.behavior.callRpc("items_list", { status: "all" })),
    ).toHaveLength(6);
  });

  it("then an offer the user could take alone pushes nothing", async () => {
    const { harness } = await load({
      modelReplies: [
        modelJson({
          items: [
            {
              kind: "ask",
              text: "Want me to also tidy the docs?",
              blocking: false,
            },
            {
              kind: "offer",
              text: "I can tidy the deployment docs.",
            },
            { kind: "status", text: "The migration is done." },
          ],
        }),
      ],
    });

    await harness.behavior.emitThreadEvent("thread.idle", {
      thread: makeThreadResponse({ id: "thr-2", title: "Tidy the docs" }),
      lastAssistantText: "Want me to also tidy the docs?",
    });

    expect(harness.inspection.sdk.callsTo("plugins.callRpc")).toEqual([]);
    expect(
      itemsOf(await harness.behavior.callRpc("items_list", { status: "all" })),
    ).toHaveLength(3);
  });

  it("then a push the boundary rejects is logged and the extracted items survive", async () => {
    const { harness } = await load({
      modelReplies: [SIX_KINDS_REPLY],
      pushError: "not_delivered: no channel received it",
    });

    await harness.behavior.emitThreadEvent("thread.idle", {
      thread: makeThreadResponse({ id: "thr-1", title: "Migrate the store" }),
      lastAssistantText: "Where should the migration point?",
    });

    expect(
      itemsOf(await harness.behavior.callRpc("items_list", { status: "all" })),
    ).toHaveLength(6);
    const pushWarnings = harness.inspection.logEntries
      .filter((entry) => entry.level === "warn")
      .map((entry) => entry.message)
      .filter((message) => message.startsWith("push notification"));
    expect(pushWarnings).toEqual([
      expect.stringContaining("not_delivered: no channel received it"),
      expect.stringContaining("not_delivered: no channel received it"),
    ]);
  });
});
