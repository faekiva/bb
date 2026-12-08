import { describe, expect, it } from "vitest";
import type { ExtractionDeps } from "../src/extraction/extract.js";
import { createFocusRegistry } from "../src/focus.js";
import {
  createBackfill,
  type ThreadSource,
} from "../src/lifecycle/backfill.js";
import {
  createIdleHandler,
  type IdleHandler,
  type IdleThread,
} from "../src/lifecycle/idle.js";
import type {
  BlockerNotification,
  PushDelivery,
  PushNotifier,
} from "../src/notifications/types.js";
import {
  createVerifiedPushes,
  type VerifiedPushes,
} from "../src/notifications/verified.js";
import type { InboxStore, Item } from "../src/store/types.js";
import type {
  VerifierRequest,
  VerifierThreads,
} from "../src/verification/threads.js";
import {
  type ClaimVerifier,
  createClaimVerifier,
} from "../src/verification/verify.js";
import {
  createFakeModel,
  createTestStore,
  modelJson,
  SIX_KINDS_REPLY,
} from "./fixtures.js";
import { createFakeNotifier, type FakeNotifier } from "./notifier-fixtures.js";

const PLUGIN_ID = "thread-inbox";

const CLAIM_ASK_REPLY = modelJson({
  items: [
    {
      kind: "ask",
      text: "I can't continue the migration until the staging health URL is back.",
      blocking: true,
      premise: "the staging health URL is broken",
    },
    { kind: "status", text: "Blocked on the staging health URL." },
  ],
});

const PLAIN_ASK_REPLY = modelJson({
  items: [{ kind: "ask", text: "Which database?", blocking: true }],
});

const PLAIN_ASK_TEXT = "Which database?";
const CLAIM_ASK_TEXT =
  "I can't continue the migration until the staging health URL is back.";

function thread(overrides: Partial<IdleThread> = {}): IdleThread {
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

function verdict(name: string, evidence: string): string {
  return JSON.stringify({ verdict: name, evidence });
}

interface Hooks {
  onCheck?: () => Promise<void>;
}

interface BenchOptions {
  replies?: string[];
  verifierReplies?: (string | Error)[];
  notifier?: FakeNotifier;
}

interface Bench {
  store: InboxStore;
  extraction: ExtractionDeps;
  handler: IdleHandler;
  verifier: ClaimVerifier;
  pushes: VerifiedPushes;
  notifier: FakeNotifier;
  requests: VerifierRequest[];
  warnings: string[];
  hooks: Hooks;
  starts: number;
  verifierAtStart: string[];
  restart(): ClaimVerifier;
  items(): Promise<Item[]>;
  claimItem(): Promise<Item>;
}

function createBench(options: BenchOptions = {}): Bench {
  const testStore = createTestStore();
  const warnings: string[] = [];
  const notifier = options.notifier ?? createFakeNotifier();
  const log = {
    warn(message: string) {
      warnings.push(message);
    },
  };
  const requests: VerifierRequest[] = [];
  const hooks: Hooks = {};
  const verifierQueue = [...(options.verifierReplies ?? [])];
  const starts = { count: 0, pendingAtStart: [] as string[] };

  const threads: VerifierThreads = {
    timeoutMs: 600_000,
    async check(request) {
      requests.push(request);
      await hooks.onCheck?.();
      const reply = verifierQueue.shift();
      if (reply === undefined) throw new Error("no verifier reply queued");
      if (reply instanceof Error) throw reply;
      return reply;
    },
  };

  const pushesFor = (notify: PushNotifier | undefined) =>
    createVerifiedPushes({
      store: testStore.store,
      notify,
      log,
      threadTitle: async (threadId) => `title of ${threadId}`,
    });

  const buildVerifier = (pushes: VerifiedPushes): ClaimVerifier =>
    createClaimVerifier({
      store: testStore.store,
      threads,
      log,
      pushes,
    });

  const extraction: ExtractionDeps = {
    store: testStore.store,
    model: createFakeModel(options.replies ?? []),
    focus: createFocusRegistry(),
    models: async () => ({
      focused: "test/focused",
      unfocused: "test/unfocused",
    }),
    now: testStore.now,
    log,
  };

  const launcher = {
    start() {
      starts.count += 1;
      void testStore.store
        .listItems({ status: "open" })
        .then((open) => {
          starts.pendingAtStart = open
            .filter((item) => item.notifyPending)
            .map((item) => `${item.kind}:${item.text}`);
        });
    },
  };

  const pushes = pushesFor(notifier);

  return {
    store: testStore.store,
    extraction,
    pushes,
    verifier: buildVerifier(pushes),
    handler: createIdleHandler({
      pluginId: PLUGIN_ID,
      extraction,
      notifications: notifier,
      verification: launcher,
      log,
    }),
    notifier,
    requests,
    warnings,
    hooks,
    get starts() {
      return starts.count;
    },
    get verifierAtStart() {
      return starts.pendingAtStart;
    },
    restart: () => buildVerifier(pushesFor(notifier)),
    items: () => testStore.store.listItems({ status: "all" }),
    async claimItem() {
      const [item] = await testStore.store.listItems({
        kinds: ["ask"],
        status: "all",
      });
      if (item === undefined) throw new Error("no ask to check");
      return item;
    },
  };
}

interface GatedNotifier extends FakeNotifier {
  readonly started: Promise<void>;
  release(): void;
}

function createGatedNotifier(): GatedNotifier {
  const notifications: BlockerNotification[] = [];
  let release: (() => void) | undefined;
  let started: (() => void) | undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const opened = new Promise<void>((resolve) => {
    started = resolve;
  });

  return {
    notifications,
    started: opened,
    release() {
      release?.();
    },
    async notify(notification: BlockerNotification): Promise<PushDelivery> {
      notifications.push(notification);
      started?.();
      await gate;
      return { ok: true, channels: ["mobile"] };
    },
  };
}

describe("given a thread whose reply blocks on an answer with no claim behind it", () => {
  it("then the push goes out as the thread goes idle, with no premise check in its way", async () => {
    const bench = createBench({ replies: [PLAIN_ASK_REPLY] });

    const outcome = await bench.handler({
      thread: thread(),
      lastAssistantText: PLAIN_ASK_TEXT,
    });

    expect(outcome?.notified).toBe(1);
    expect(outcome?.awaitingVerification).toEqual([]);
    expect(bench.notifier.notifications).toEqual([
      {
        itemId: expect.any(String),
        threadId: "thr-1",
        kind: "ask",
        text: PLAIN_ASK_TEXT,
        threadTitle: "Migrate the store",
      },
    ]);
    expect(bench.requests).toEqual([]);
    expect((await bench.claimItem()).notifyPending).toBe(false);
  });
});

describe("given a blocking ask that rests on a claim about the world", () => {
  it("then nothing is pushed while the claim is unchecked or being checked", async () => {
    const bench = createBench({
      replies: [CLAIM_ASK_REPLY],
      verifierReplies: [
        verdict("verified", "Loaded https://example.test/health: 503."),
      ],
    });

    const outcome = await bench.handler({
      thread: thread(),
      lastAssistantText: CLAIM_ASK_TEXT,
    });

    expect(outcome?.notified).toBe(0);
    expect(outcome?.awaitingVerification).toHaveLength(1);
    expect(bench.notifier.notifications).toEqual([]);
    expect(bench.starts).toBe(1);
    const queued = await bench.claimItem();
    expect(queued).toMatchObject({
      status: "open",
      blocking: true,
      verification: "unverified",
      notifyPending: true,
    });

    let duringCheck: { verification?: string; pushes: number } = { pushes: -1 };
    bench.hooks.onCheck = async () => {
      const current = await bench.store.getItem(queued.id);
      duringCheck = {
        verification: current?.verification,
        pushes: bench.notifier.notifications.length,
      };
    };

    const report = await bench.verifier.verifyPending();

    expect(report).toMatchObject({ claims: 1, verified: 1 });
    expect(duringCheck).toEqual({ verification: "verifying", pushes: 0 });
    expect(bench.notifier.notifications).toEqual([
      {
        itemId: queued.id,
        threadId: "thr-1",
        kind: "ask",
        text: CLAIM_ASK_TEXT,
        threadTitle: "title of thr-1",
      },
    ]);
    expect((await bench.store.getItem(queued.id))?.notifyPending).toBe(false);
  });

  it("then the item is already held for its check when the check is dispatched", async () => {
    const bench = createBench({ replies: [CLAIM_ASK_REPLY] });

    await bench.handler({
      thread: thread(),
      lastAssistantText: CLAIM_ASK_TEXT,
    });
    await Promise.resolve();

    expect(bench.verifierAtStart).toEqual([`ask:${CLAIM_ASK_TEXT}`]);
  });

  it("then the same reply extracted again, and further checks, push nothing more", async () => {
    const bench = createBench({
      replies: [CLAIM_ASK_REPLY, CLAIM_ASK_REPLY],
      verifierReplies: [verdict("verified", "503 confirmed.")],
    });

    await bench.handler({
      thread: thread(),
      lastAssistantText: CLAIM_ASK_TEXT,
    });
    await bench.verifier.verifyPending();
    expect(bench.notifier.notifications).toHaveLength(1);

    await bench.handler({
      thread: thread(),
      lastAssistantText: CLAIM_ASK_TEXT,
    });
    await bench.verifier.verifyPending();

    expect(bench.notifier.notifications).toHaveLength(1);
    expect(bench.requests).toHaveLength(1);
  });

  it("then a restart checks nothing twice and pushes nothing twice", async () => {
    const bench = createBench({
      replies: [CLAIM_ASK_REPLY],
      verifierReplies: [verdict("verified", "503 confirmed.")],
    });

    await bench.handler({
      thread: thread(),
      lastAssistantText: CLAIM_ASK_TEXT,
    });
    await bench.verifier.verifyPending();
    expect(bench.notifier.notifications).toHaveLength(1);

    const afterRestart = bench.restart();
    await afterRestart.verifyPending();
    await afterRestart.verifyPending();

    expect(bench.notifier.notifications).toHaveLength(1);
    expect(bench.requests).toHaveLength(1);
  });

  it("then a blocker settled but never pushed before a crash is pushed exactly once by the next pass", async () => {
    const bench = createBench({ replies: [CLAIM_ASK_REPLY] });

    await bench.handler({
      thread: thread(),
      lastAssistantText: CLAIM_ASK_TEXT,
    });
    const queued = await bench.claimItem();
    await bench.store.updateItem(queued.id, { verification: "verified" });
    expect(bench.notifier.notifications).toEqual([]);

    const afterRestart = bench.restart();
    await afterRestart.verifyPending();
    expect(bench.notifier.notifications).toHaveLength(1);

    await afterRestart.verifyPending();
    expect(bench.notifier.notifications).toHaveLength(1);
  });
});

describe("given a claim the verifier does not confirm", () => {
  it("then a refuted claim pushes nothing and dismisses its item", async () => {
    const bench = createBench({
      replies: [CLAIM_ASK_REPLY],
      verifierReplies: [
        verdict("refuted", "The URL answered 200 OK from this host."),
      ],
    });

    await bench.handler({
      thread: thread(),
      lastAssistantText: CLAIM_ASK_TEXT,
    });
    await bench.verifier.verifyPending();
    await bench.verifier.verifyPending();

    expect(bench.notifier.notifications).toEqual([]);
    expect((await bench.claimItem()).status).toBe("closed");
  });

  it("then an inconclusive claim pushes nothing and dismisses its item", async () => {
    const bench = createBench({
      replies: [CLAIM_ASK_REPLY],
      verifierReplies: [
        verdict("inconclusive", "The host is private and I have no access."),
      ],
    });

    await bench.handler({
      thread: thread(),
      lastAssistantText: CLAIM_ASK_TEXT,
    });
    await bench.verifier.verifyPending();
    await bench.verifier.verifyPending();

    expect(bench.notifier.notifications).toEqual([]);
    expect((await bench.claimItem()).status).toBe("closed");
  });

  it("then a verdict that arrives for a claim rewritten meanwhile pushes nothing", async () => {
    const bench = createBench({
      replies: [CLAIM_ASK_REPLY],
      verifierReplies: [verdict("verified", "503 confirmed.")],
    });

    await bench.handler({
      thread: thread(),
      lastAssistantText: CLAIM_ASK_TEXT,
    });
    const queued = await bench.claimItem();
    bench.hooks.onCheck = async () => {
      await bench.store.updateItem(queued.id, {
        premise: "the staging health URL is still broken",
        verification: "unverified",
      });
    };

    const report = await bench.verifier.verifyPending();

    expect(report).toMatchObject({ verified: 0, skipped: 1 });
    expect(bench.notifier.notifications).toEqual([]);
    const after = await bench.store.getItem(queued.id);
    expect(after).toMatchObject({
      status: "open",
      verification: "unverified",
      notifyPending: true,
    });
  });
});

describe("given a push the boundary refuses after the claim verified", () => {
  it("then the failure is logged, the item is not marked sent, and one pass later it lands once", async () => {
    let broken = true;
    const bench = createBench({
      replies: [CLAIM_ASK_REPLY],
      verifierReplies: [verdict("verified", "503 confirmed.")],
      notifier: createFakeNotifier({ failWhen: () => broken }),
    });

    await bench.handler({
      thread: thread(),
      lastAssistantText: CLAIM_ASK_TEXT,
    });
    const queued = await bench.claimItem();

    await bench.verifier.verifyPending();

    expect(bench.notifier.notifications).toHaveLength(1);
    expect(bench.warnings).toEqual([
      expect.stringContaining(
        `push notification for a blocking ask (${queued.id}) on thr-1 failed`,
      ),
    ]);
    expect((await bench.store.getItem(queued.id))).toMatchObject({
      verification: "verified",
      notifyPending: true,
    });

    broken = false;
    await bench.verifier.verifyPending();
    await bench.verifier.verifyPending();

    expect(bench.notifier.notifications).toHaveLength(2);
    expect((await bench.store.getItem(queued.id))?.notifyPending).toBe(false);
  });
});

describe("given an install backfill of threads that predate the plugin", () => {
  it("then a blocking claim it extracts is checked but never pushed", async () => {
    const bench = createBench({
      replies: [CLAIM_ASK_REPLY],
      verifierReplies: [verdict("verified", "503 confirmed.")],
    });
    let starts = 0;
    const source: ThreadSource = {
      async listOpenThreads() {
        return [{ id: "thr-1", projectId: "proj-1", title: "Migrate the store" }];
      },
      async latestReply() {
        return CLAIM_ASK_TEXT;
      },
    };
    const backfill = createBackfill({
      source,
      extraction: bench.extraction,
      verification: {
        start() {
          starts += 1;
        },
      },
      log: { warn() {}, info() {} },
    });

    const report = await backfill();
    await bench.verifier.verifyPending();

    expect(report).toMatchObject({ extracted: 1, created: 2 });
    expect(starts).toBe(1);
    expect(bench.requests).toHaveLength(1);
    expect((await bench.claimItem()).verification).toBe("verified");
    expect(bench.notifier.notifications).toEqual([]);
  });
});

describe("given a reply that produces every kind of item", () => {
  it("then only the two blockers are pushed and a verified find never becomes a third", async () => {
    const bench = createBench({
      replies: [SIX_KINDS_REPLY],
      verifierReplies: [verdict("verified", "503 confirmed.")],
    });

    const outcome = await bench.handler({
      thread: thread(),
      lastAssistantText: "Where should the migration point?",
    });
    await bench.verifier.verifyPending();

    expect(outcome?.notified).toBe(2);
    expect(
      bench.notifier.notifications.map((entry) => entry.kind),
    ).toEqual(["ask", "your-task"]);
    const items = await bench.items();
    expect(
      items.find((item) => item.kind === "find")?.verification,
    ).toBe("verified");
    expect(items.filter((item) => item.notifyPending)).toEqual([]);
  });
});

describe("given a push already in flight for an item", () => {
  it("then a verification pass that runs while it is in flight does not push it again", async () => {
    const notifier = createGatedNotifier();
    const bench = createBench({
      replies: [CLAIM_ASK_REPLY],
      verifierReplies: [verdict("verified", "503 confirmed.")],
      notifier,
    });

    await bench.handler({
      thread: thread(),
      lastAssistantText: CLAIM_ASK_TEXT,
    });
    const queued = await bench.claimItem();

    const first = bench.verifier.verifyPending();
    await notifier.started;

    const second = bench.verifier.verifyPending();
    await second;
    expect(notifier.notifications).toHaveLength(1);

    notifier.release();
    await first;

    expect(notifier.notifications).toHaveLength(1);
    expect(notifier.notifications[0]?.itemId).toBe(queued.id);
    expect((await bench.store.getItem(queued.id))?.notifyPending).toBe(false);
  });

  it("then two concurrent passes over a settled, unpushed blocker deliver it once", async () => {
    const notifier = createGatedNotifier();
    const bench = createBench({
      replies: [CLAIM_ASK_REPLY],
      verifierReplies: [verdict("verified", "503 confirmed.")],
      notifier,
    });

    await bench.handler({
      thread: thread(),
      lastAssistantText: CLAIM_ASK_TEXT,
    });
    const queued = await bench.claimItem();
    await bench.store.updateItem(queued.id, { verification: "verified" });
    expect(notifier.notifications).toEqual([]);

    const both = Promise.all([
      bench.verifier.verifyPending(),
      bench.verifier.verifyPending(),
    ]);
    await notifier.started;
    notifier.release();
    await both;

    expect(notifier.notifications).toHaveLength(1);
    expect((await bench.store.getItem(queued.id))?.notifyPending).toBe(false);

    notifier.release();
    await bench.verifier.verifyPending();
    expect(notifier.notifications).toHaveLength(1);
  });

  it("then two concurrent flushes over the same held push deliver it once", async () => {
    const notifier = createGatedNotifier();
    const bench = createBench({
      replies: [CLAIM_ASK_REPLY],
      verifierReplies: [verdict("verified", "503 confirmed.")],
      notifier,
    });

    await bench.handler({
      thread: thread(),
      lastAssistantText: CLAIM_ASK_TEXT,
    });
    const queued = await bench.claimItem();
    await bench.store.updateItem(queued.id, { verification: "verified" });

    const both = Promise.all([bench.pushes.flush(), bench.pushes.flush()]);
    await notifier.started;
    notifier.release();
    const reports = await both;

    expect(notifier.notifications).toHaveLength(1);
    expect(reports.map((report) => report.pushed).sort()).toEqual([0, 1]);
    expect((await bench.store.getItem(queued.id))?.notifyPending).toBe(false);
  });
});
