import { describe, expect, it } from "vitest";
import type { ExtractionDeps } from "../src/extraction/extract.js";
import { createFocusRegistry } from "../src/focus.js";
import { closeItemsForArchivedThread } from "../src/lifecycle/archive.js";
import {
  createIdleHandler,
  type IdleThread,
  shouldExtract,
} from "../src/lifecycle/idle.js";
import { createThreadQueue } from "../src/lifecycle/queue.js";
import type { CompletionRequest, ModelClient } from "../src/model/client.js";
import {
  createFakeModel,
  createTestStore,
  modelJson,
  type FakeModel,
} from "./fixtures.js";
import { createFakeNotifier } from "./notifier-fixtures.js";

const PLUGIN_ID = "thread-inbox";

function thread(overrides: Partial<IdleThread> = {}): IdleThread {
  return {
    id: "thr-1",
    projectId: "proj-1",
    title: "Ship the inbox",
    visibility: "visible",
    originPluginId: null,
    archivedAt: null,
    ...overrides,
  };
}

function setup(model: ModelClient = createFakeModel([])) {
  const testStore = createTestStore();
  const warnings: string[] = [];
  const verification = { starts: 0, start() { this.starts += 1; } };
  const extraction: ExtractionDeps = {
    store: testStore.store,
    model,
    focus: createFocusRegistry(),
    models: async () => ({ focused: "test/focused", unfocused: "test/unfocused" }),
    now: testStore.now,
    log: {
      warn(message) {
        warnings.push(message);
      },
    },
  };
  const handler = createIdleHandler({
    pluginId: PLUGIN_ID,
    extraction,
    verification,
    log: extraction.log ?? { warn() {} },
  });
  return { ...testStore, handler, warnings, verification };
}

describe("given an idle event the plugin should not read", () => {
  it("then a hidden worker, a thread this plugin started, an archived thread and an empty reply are all skipped", () => {
    expect(shouldExtract(thread(), "reply", PLUGIN_ID)).toBe(true);
    expect(
      shouldExtract(thread({ visibility: "hidden" }), "reply", PLUGIN_ID),
    ).toBe(false);
    expect(
      shouldExtract(thread({ originPluginId: PLUGIN_ID }), "reply", PLUGIN_ID),
    ).toBe(false);
    expect(
      shouldExtract(thread({ archivedAt: Date.now() }), "reply", PLUGIN_ID),
    ).toBe(false);
    expect(shouldExtract(thread(), null, PLUGIN_ID)).toBe(false);
    expect(shouldExtract(thread(), "   ", PLUGIN_ID)).toBe(false);
  });

  it("then the handler makes no model call for them", async () => {
    const bench = setup();
    const idle = bench.handler;

    expect(
      await idle({ thread: thread({ visibility: "hidden" }), lastAssistantText: "reply" }),
    ).toBeUndefined();
    expect(
      await idle({ thread: thread({ originPluginId: PLUGIN_ID }), lastAssistantText: "reply" }),
    ).toBeUndefined();
    expect(
      await idle({ thread: thread(), lastAssistantText: null }),
    ).toBeUndefined();
    expect(await bench.store.listItems({ status: "all" })).toEqual([]);
  });
});

describe("given a visible thread that goes idle", () => {
  it("then its final reply is extracted into items", async () => {
    const bench = setup(
      createFakeModel([
        modelJson({ items: [{ kind: "ask", text: "Which database?" }] }),
      ]),
    );

    const outcome = await bench.handler({
      thread: thread(),
      lastAssistantText: "Which database should this use?",
    });

    expect(outcome?.ran).toBe(true);
    expect(
      (await bench.store.listItems({ threadId: "thr-1" })).map(
        (item) => item.text,
      ),
    ).toEqual(["Which database?"]);
  });
});

describe("given an extracted item resting on a claim about the world", () => {
  it("then the idle asks for the claim to be checked", async () => {
    const bench = setup(
      createFakeModel([
        modelJson({
          items: [
            {
              kind: "find",
              text: "The staging health URL returns 503.",
              premise: "the staging health URL is broken",
            },
          ],
        }),
      ]),
    );

    await bench.handler({ thread: thread(), lastAssistantText: "The URL is down." });

    expect(bench.verification.starts).toBe(1);
  });

  it("then an idle the plugin must not read asks for no check", async () => {
    const bench = setup();

    await bench.handler({
      thread: thread({ originPluginId: PLUGIN_ID }),
      lastAssistantText: "I checked the URL.",
    });
    await bench.handler({
      thread: thread({ visibility: "hidden" }),
      lastAssistantText: "reply",
    });

    expect(bench.verification.starts).toBe(0);
  });

  it("then an extraction that throws asks for no check", async () => {
    const bench = setup({
      async complete() {
        throw new Error("provider overloaded");
      },
    });

    await bench.handler({ thread: thread(), lastAssistantText: "reply" });

    expect(bench.verification.starts).toBe(0);
  });
});

describe("given two idles for the same thread", () => {
  it("then the extractions run one after the other", async () => {
    let running = 0;
    let peak = 0;
    const requests: CompletionRequest[] = [];
    const model: ModelClient = {
      async complete(request) {
        requests.push(request);
        running += 1;
        peak = Math.max(peak, running);
        await new Promise((resolve) => setTimeout(resolve, 5));
        running -= 1;
        return modelJson({ items: [{ kind: "status", text: `seen ${requests.length}` }] });
      },
    };
    const bench = setup(model);

    await Promise.all([
      bench.handler({ thread: thread(), lastAssistantText: "first" }),
      bench.handler({ thread: thread(), lastAssistantText: "second" }),
    ]);

    expect(peak).toBe(1);
    expect(requests).toHaveLength(2);
  });
});

describe("given an extraction that throws", () => {
  it("then the idle is logged and leaves the items as they were", async () => {
    const model: FakeModel = {
      requests: [],
      async complete() {
        throw new Error("provider overloaded");
      },
    };
    const bench = setup(model);

    const outcome = await bench.handler({
      thread: thread(),
      lastAssistantText: "reply",
    });

    expect(outcome).toBeUndefined();
    expect(bench.warnings.join("\n")).toContain("provider overloaded");
  });
});

describe("given an archive that lands between an extraction's write and its announce", () => {
  it("then the items are written and no push goes out for the archived thread", async () => {
    const testStore = createTestStore();
    const notifications = createFakeNotifier();
    let probes = 0;
    const handler = createIdleHandler({
      pluginId: PLUGIN_ID,
      extraction: {
        store: testStore.store,
        model: createFakeModel([
          modelJson({ items: [{ kind: "ask", text: "Which database?", blocking: true }] }),
        ]),
        focus: createFocusRegistry(),
        models: async () => ({
          focused: "test/focused",
          unfocused: "test/unfocused",
        }),
        now: testStore.now,
        archived: async () => {
          probes += 1;
          return probes > 1;
        },
      },
      notifications,
      log: { warn() {} },
    });

    const outcome = await handler({
      thread: thread(),
      lastAssistantText: "Which database should this use?",
    });

    expect(probes).toBe(2);
    expect(outcome?.notified).toBe(0);
    expect(notifications.notifications).toEqual([]);
    expect(await testStore.store.listItems({ threadId: "thr-1" })).toHaveLength(
      1,
    );
  });
});

describe("given an archive queued behind an in-flight extraction", () => {
  it("then the archive's closure runs after the extraction has written, leaving nothing open", async () => {
    const testStore = createTestStore();
    const queue = createThreadQueue();
    const order: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const handler = createIdleHandler({
      pluginId: PLUGIN_ID,
      queue,
      extraction: {
        store: testStore.store,
        model: {
          async complete() {
            await gate;
            order.push("extraction");
            return modelJson({
              items: [{ kind: "offer", text: "I can also tidy the docs." }],
            });
          },
        },
        focus: createFocusRegistry(),
        models: async () => ({
          focused: "test/focused",
          unfocused: "test/unfocused",
        }),
        now: testStore.now,
      },
      log: { warn() {} },
    });

    const idle = handler({ thread: thread(), lastAssistantText: "reply" });
    const archive = queue.run("thr-1", async () => {
      order.push("archive");
      return closeItemsForArchivedThread(
        { store: testStore.store },
        { id: "thr-1" },
      );
    });
    release();
    await idle;

    expect(await archive).toBe(1);
    expect(order).toEqual(["extraction", "archive"]);
    const items = await testStore.store.listItems({
      threadId: "thr-1",
      status: "all",
    });
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      status: "closed",
      closure: { how: "archived", evidence: "thread archived" },
    });
  });
});
