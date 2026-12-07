import {
  createFakePluginHost,
  type FakePluginHost,
} from "@get-bb/plugin-sdk/testing";
import { afterEach, describe, expect, it } from "vitest";
import type { ExtractionDeps } from "../src/extraction/extract.js";
import { createFocusRegistry } from "../src/focus.js";
import {
  createIdleHandler,
  type IdleHandler,
  type IdleThread,
} from "../src/lifecycle/idle.js";
import { notifyBlockers } from "../src/notifications/deliver.js";
import { createPushNotifier } from "../src/notifications/push.js";
import { notificationBody, notificationTitle } from "../src/notifications/text.js";
import type { PushNotifier } from "../src/notifications/types.js";
import type { InboxStore } from "../src/store/types.js";
import {
  createFakeModel,
  createTestStore,
  modelJson,
  SIX_KINDS_REPLY,
} from "./fixtures.js";
import { createFakeNotifier, type FakeNotifier } from "./notifier-fixtures.js";

const PLUGIN_ID = "thread-inbox";

function pushRequest(args: unknown[]): {
  pluginId?: string;
  method?: string;
  input?: { title?: string; body?: string; threadId?: string };
} {
  return (args[0] ?? {}) as {
    pluginId?: string;
    method?: string;
    input?: { title?: string; body?: string; threadId?: string };
  };
}

describe("given the push boundary a plugin sends bb push notifications through", () => {
  const hosts: FakePluginHost[] = [];

  const pushHost = (
    callRpc: (args: unknown) => Promise<unknown>,
  ): FakePluginHost => {
    const host = createFakePluginHost({
      pluginId: PLUGIN_ID,
      sdk: { plugins: { callRpc } },
    });
    hosts.push(host);
    return host;
  };

  afterEach(async () => {
    for (const host of hosts.splice(0)) await host.harness.lifecycle.dispose();
  });

  it("then a blocking ask becomes one push through the push-notifications plugin for its thread", async () => {
    const host = pushHost(async () => ({ ok: true, channels: ["mobile"] }));
    const notifier = createPushNotifier(host.bb);

    await notifier.notify({
      itemId: "item-1",
      threadId: "thr-1",
      threadTitle: "Migrate the store",
      kind: "ask",
      text: "I can't continue the migration until you choose a database name.",
    });

    const calls = host.harness.inspection.sdk.callsTo("plugins.callRpc");
    expect(calls).toHaveLength(1);
    expect(pushRequest(calls[0] ?? [])).toEqual(
      expect.objectContaining({
        pluginId: "push-notifications",
        method: "notifications.send",
        input: {
          title: "Blocked: Migrate the store",
          body: "I can't continue the migration until you choose a database name.",
          threadId: "thr-1",
        },
      }),
    );
  });

  it("then the delivery reports the channels the boundary reached", async () => {
    const host = pushHost(async () => ({
      ok: true,
      channels: ["web", "desktop"],
    }));

    const delivery = await createPushNotifier(host.bb).notify({
      itemId: "item-1",
      threadId: "thr-1",
      threadTitle: null,
      kind: "your-task",
      text: "Create a read-only database token.",
    });

    expect(delivery).toEqual({ ok: true, channels: ["web", "desktop"] });
  });

  it("then a thread with no title and a long reply still fit the push limits", async () => {
    const host = pushHost(async () => ({ ok: true, channels: [] }));
    const notifier = createPushNotifier(host.bb);

    const title = notificationTitle({
      itemId: "item-1",
      threadId: "thr-1",
      threadTitle: null,
      kind: "your-task",
      text: "x",
    });
    const body = notificationBody({
      itemId: "item-1",
      threadId: "thr-1",
      threadTitle: "  Migrate\n the   store ",
      kind: "ask",
      text: `  ${"a".repeat(400)}  `,
    });

    expect(title).toBe("Your task is waiting");
    expect([...body]).toHaveLength(180);
    expect(body.endsWith("…")).toBe(true);
    expect(body.includes("\n")).toBe(false);

    await notifier.notify({
      itemId: "item-1",
      threadId: "thr-1",
      threadTitle: "Migrate\n the   store",
      kind: "ask",
      text: "Which database?",
    });

    expect(pushRequest(host.harness.inspection.sdk.callsTo("plugins.callRpc")[0] ?? []).input?.title).toBe(
      "Blocked: Migrate the store",
    );
  });

  it("then a push the boundary rejects surfaces to its caller", async () => {
    const host = pushHost(async () => {
      throw new Error("not_delivered: no channel received it");
    });

    await expect(
      createPushNotifier(host.bb).notify({
        itemId: "item-1",
        threadId: "thr-1",
        threadTitle: "Migrate the store",
        kind: "ask",
        text: "Which database?",
      }),
    ).rejects.toThrow("not_delivered");
  });
});

describe("given blockers to deliver", () => {
  it("then each blocker is sent once and a rejection is logged without stopping the rest", async () => {
    const notifier = createFakeNotifier({
      failWhen: (notification) => notification.kind === "your-task",
    });
    const warnings: string[] = [];

    const result = await notifyBlockers(
      { notify: notifier, log: { warn: (message) => warnings.push(message) } },
      { id: "thr-1", title: "Migrate the store" },
      [
        {
          itemId: "item-1",
          threadId: "thr-1",
          kind: "ask",
          text: "Which database?",
        },
        {
          itemId: "item-2",
          threadId: "thr-1",
          kind: "your-task",
          text: "Create a token.",
        },
      ],
    );

    expect(result).toEqual({
      notified: 1,
      notifyFailed: 1,
      awaitingVerification: [],
    });
    expect(notifier.notifications.map((entry) => entry.itemId)).toEqual([
      "item-1",
      "item-2",
    ]);
    expect(warnings).toEqual([
      expect.stringContaining("push notification for a blocking your-task (item-2) on thr-1 failed"),
    ]);
  });

  it("then with no notifier configured nothing is sent", async () => {
    const result = await notifyBlockers(
      { notify: undefined, log: { warn() {} } },
      { id: "thr-1", title: "Migrate the store" },
      [
        {
          itemId: "item-1",
          threadId: "thr-1",
          kind: "ask",
          text: "Which database?",
        },
      ],
    );

    expect(result).toEqual({
      notified: 0,
      notifyFailed: 0,
      awaitingVerification: [],
    });
  });

  it("then a blocker resting on a claim is held for its check instead of being sent", async () => {
    const notifier = createFakeNotifier();
    const warnings: string[] = [];

    const result = await notifyBlockers(
      { notify: notifier, log: { warn: (message) => warnings.push(message) } },
      { id: "thr-1", title: "Migrate the store" },
      [
        {
          itemId: "item-1",
          threadId: "thr-1",
          kind: "ask",
          text: "Which database?",
        },
        {
          itemId: "item-2",
          threadId: "thr-1",
          kind: "ask",
          text: "I can't continue until the staging health URL is back.",
          premise: "the staging health URL is broken",
        },
      ],
    );

    expect(notifier.notifications.map((entry) => entry.itemId)).toEqual([
      "item-1",
    ]);
    expect(result.notified).toBe(1);
    expect(result.awaitingVerification).toEqual([
      {
        itemId: "item-2",
        threadId: "thr-1",
        kind: "ask",
        text: "I can't continue until the staging health URL is back.",
        premise: "the staging health URL is broken",
      },
    ]);
    expect(warnings).toEqual([]);
  });
});

function idleThread(overrides: Partial<IdleThread> = {}): IdleThread {
  return {
    id: "thr-1",
    projectId: "proj-1",
    title: "Migrate the store",
    visibility: "visible",
    originPluginId: null,
    archivedAt: null,
    ...overrides,
  };
}

interface Bench {
  store: InboxStore;
  handler: IdleHandler;
  notifications: FakeNotifier;
  warnings: string[];
}

function bench(
  replies: string[],
  options: { notifier?: PushNotifier | "none" } = {},
): Bench {
  const testStore = createTestStore();
  const warnings: string[] = [];
  const notifications = createFakeNotifier();
  const log = {
    warn(message: string) {
      warnings.push(message);
    },
  };
  const extraction: ExtractionDeps = {
    store: testStore.store,
    model: createFakeModel(replies),
    focus: createFocusRegistry(),
    models: async () => ({
      focused: "test/focused",
      unfocused: "test/unfocused",
    }),
    now: testStore.now,
    log,
  };
  const notifier =
    options.notifier === "none" ? undefined : (options.notifier ?? notifications);

  return {
    store: testStore.store,
    notifications,
    warnings,
    handler: createIdleHandler({
      pluginId: PLUGIN_ID,
      extraction,
      ...(notifier === undefined ? {} : { notifications: notifier }),
      log,
    }),
  };
}

describe("given a reply that blocks on an answer and on a token, and offers, finds, reports and names a pull request", () => {
  it("then exactly two pushes are sent, one for the blocking ask and one for the your-task", async () => {
    const subject = bench([SIX_KINDS_REPLY]);

    const outcome = await subject.handler({
      thread: idleThread(),
      lastAssistantText: "Where should the migration point?",
    });

    expect(outcome?.notified).toBe(2);
    expect(outcome?.notifyFailed).toBe(0);
    expect(
      subject.notifications.notifications.map((entry) => [
        entry.kind,
        entry.threadId,
        entry.threadTitle,
      ]),
    ).toEqual([
      ["ask", "thr-1", "Migrate the store"],
      ["your-task", "thr-1", "Migrate the store"],
    ]);
    const items = await subject.store.listItems({ status: "all" });
    expect(items.map((item) => item.kind).sort()).toEqual(
      ["ask", "find", "offer", "pr", "status", "your-task"].sort(),
    );
  });

  it("then a second idle on the same reply sends no further push", async () => {
    const subject = bench([SIX_KINDS_REPLY, SIX_KINDS_REPLY]);

    await subject.handler({
      thread: idleThread(),
      lastAssistantText: "Where should the migration point?",
    });
    const again = await subject.handler({
      thread: idleThread(),
      lastAssistantText: "Where should the migration point?",
    });

    expect(again?.updated).toBe(6);
    expect(again?.notified).toBe(0);
    expect(subject.notifications.notifications).toHaveLength(2);
    expect(await subject.store.listItems({ status: "all" })).toHaveLength(6);
  });

  it("then a genuinely new blocking item on the next reply is pushed on its own", async () => {
    const subject = bench([
      modelJson({ items: [{ kind: "ask", text: "Which database?", blocking: true }] }),
      modelJson({
        items: [
          { kind: "ask", text: "Which database?", blocking: true },
          { kind: "your-task", text: "Create a read-only token.", blocking: true },
        ],
      }),
    ]);

    await subject.handler({
      thread: idleThread(),
      lastAssistantText: "Which database?",
    });
    await subject.handler({
      thread: idleThread(),
      lastAssistantText: "Which database? Also create a token.",
    });

    expect(
      subject.notifications.notifications.map((entry) => entry.text),
    ).toEqual(["Which database?", "Create a read-only token."]);
  });

  it("then an ask the reply does not call blocking sends no push", async () => {
    const subject = bench([
      modelJson({
        items: [
          { kind: "ask", text: "Want me to also tidy the docs?" },
          { kind: "offer", text: "I can tidy the docs." },
        ],
      }),
    ]);

    const outcome = await subject.handler({
      thread: idleThread(),
      lastAssistantText: "Want me to also tidy the docs?",
    });

    expect(outcome?.created).toBe(2);
    expect(outcome?.notified).toBe(0);
    expect(subject.notifications.notifications).toEqual([]);
  });

  it("then an item that starts blocking on a later rewrite is pushed once", async () => {
    const subject = bench([
      modelJson({ items: [{ kind: "ask", text: "Which database?" }] }),
      modelJson({
        items: [
          {
            id: "item-1",
            kind: "ask",
            text: "Which database?",
            blocking: true,
          },
        ],
      }),
    ]);

    await subject.handler({
      thread: idleThread(),
      lastAssistantText: "Which database?",
    });
    expect(subject.notifications.notifications).toEqual([]);

    await subject.handler({
      thread: idleThread(),
      lastAssistantText: "I can't continue until you pick a database.",
    });

    expect(
      subject.notifications.notifications.map((entry) => entry.itemId),
    ).toEqual(["item-1"]);
  });

  it("then a rejected push is logged, the item stays stored and the next idle still runs", async () => {
    const failing = createFakeNotifier({ failWhen: () => true });
    const subject = bench([SIX_KINDS_REPLY], { notifier: failing });

    const outcome = await subject.handler({
      thread: idleThread(),
      lastAssistantText: "Where should the migration point?",
    });

    expect(outcome?.notified).toBe(0);
    expect(outcome?.notifyFailed).toBe(2);
    expect(subject.warnings).toEqual([
      expect.stringContaining("push-notifications refused the push"),
      expect.stringContaining("push-notifications refused the push"),
    ]);
    expect(await subject.store.listItems({ status: "all" })).toHaveLength(6);
  });

  it("then with notifications disabled the items are extracted and nothing is pushed", async () => {
    const subject = bench([SIX_KINDS_REPLY], { notifier: "none" });

    const outcome = await subject.handler({
      thread: idleThread(),
      lastAssistantText: "Where should the migration point?",
    });

    expect(outcome?.created).toBe(6);
    expect(outcome?.notified).toBe(0);
    expect(await subject.store.listItems({ status: "all" })).toHaveLength(6);
  });
});
