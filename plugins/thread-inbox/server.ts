import {
  experimental_PluginRpcRefusal,
  type BbPluginApi,
} from "@get-bb/plugin-sdk";
import { createSdkAnswerDelivery } from "./src/answers/delivery.js";
import { createAnswerQueue } from "./src/answers/queue.js";
import { INBOX_CHANNEL } from "./src/channels.js";
import { errorMessage } from "./src/errors.js";
import type { NewBlocker } from "./src/extraction/blocking.js";
import { type ExtractionDeps } from "./src/extraction/extract.js";
import { createFindFiler } from "./src/filing/filer.js";
import { createFilingHostClient } from "./src/filing/host-client.js";
import { createSdkThreadTitles } from "./src/filing/threads.js";
import { createWorldSource } from "./src/filing/world.js";
import { createSdkWorkspaceSource } from "./src/filing/workspaces.js";
import { createFocusRegistry } from "./src/focus.js";
import {
  closeItemsForArchivedThread,
  reopenItemsForUnarchivedThread,
} from "./src/lifecycle/archive.js";
import {
  createBackfill,
  createExtractionCatchUp,
} from "./src/lifecycle/backfill.js";
import { createIdleHandler, isInboxThread } from "./src/lifecycle/idle.js";
import { createThreadQueue } from "./src/lifecycle/queue.js";
import { createThreadModelClient } from "./src/model/client.js";
import { announceBlockers } from "./src/notifications/announce.js";
import { parsePicker } from "./src/pending/picker.js";
import { createSdkPickerSource } from "./src/pending/source.js";
import { createPickerSync } from "./src/pending/sync.js";
import { createPushNotifier } from "./src/notifications/push.js";
import { createVerifiedPushes } from "./src/notifications/verified.js";
import { createPrActions } from "./src/prs/actions.js";
import { createSdkPrChildStarter } from "./src/prs/delivery.js";
import { discoverLinkedPullRequests, discoverPullRequests } from "./src/prs/discover.js";
import { createPrHostClient } from "./src/prs/host-client.js";
import { reconcilePullRequests } from "./src/prs/reconcile.js";
import { createPrRefresher } from "./src/prs/refresh.js";
import { listInboxThreads } from "./src/read/inbox-threads.js";
import { inboxRpcContract, toJson } from "./src/rpc.js";
import {
  readExtractionModels,
  readFilingSettings,
  readSubstrateDir,
  settingsDescriptors,
} from "./src/settings.js";
import { createSweepFacts, createWorkspaceReader } from "./src/sweep/facts.js";
import { createGitHostClient } from "./src/sweep/git.js";
import { createModelHeldReasons } from "./src/sweep/held.js";
import { createSdkLaterThreads } from "./src/sweep/later.js";
import { createThreadPress } from "./src/sweep/press.js";
import { createShelfState } from "./src/sweep/shelf.js";
import { createModelStaleJudge } from "./src/sweep/stale.js";
import { createSweep } from "./src/sweep/sweep.js";
import { createSdkLiveThreads } from "./src/sweep/threads.js";
import { PressError } from "./src/sweep/types.js";
import {
  hasRunBackfill,
  markBackfillRan,
  readExtractionAttempts,
  readSweepState,
  writeExtractionAttempts,
  writeSweepState,
} from "./src/store/kv.js";
import { openPluginStorage } from "./src/store/plugin-storage.js";
import { createSdkThreadSource } from "./src/threads.js";
import { createSdkVerifierThreads } from "./src/verification/threads.js";
import { createClaimVerifier } from "./src/verification/verify.js";

export default async function plugin(bb: BbPluginApi) {
  const store = openPluginStorage(bb);
  const focus = createFocusRegistry();
  const settings = bb.settings.define(settingsDescriptors);

  const shelf = createShelfState({
    store,
    state: {
      read: () => readSweepState(bb),
      write: (next) => writeSweepState(bb, next),
    },
  });
  const shelvedIds = async (): Promise<ReadonlySet<string>> =>
    new Set((await shelf.shelved(new Map())).keys());

  const notifications = createPushNotifier(bb);
  const threadTitles = createSdkThreadTitles(bb);
  const threadQueue = createThreadQueue();

  const archivedThread = async (threadId: string): Promise<boolean> => {
    try {
      const thread = await bb.sdk.threads.get({ threadId });
      return thread.archivedAt !== null;
    } catch (error: unknown) {
      bb.log.warn(
        `thread-inbox could not re-read whether ${threadId} is archived: ${errorMessage(error)}`,
      );
      return false;
    }
  };

  const pickers = createPickerSync({
    store,
    source: createSdkPickerSource(bb),
    log: bb.log,
    archived: archivedThread,
    changed: () => {
      bb.realtime.publish(INBOX_CHANNEL, { changed: "items" });
    },
  });

  const announceQuestions = async (
    thread: { id: string; title: string | null },
    blockers: readonly NewBlocker[],
  ): Promise<void> => {
    if (blockers.length === 0) return;
    const shelved = await shelvedIds().catch(() => null);
    if (shelved !== null && shelved.has(thread.id)) return;
    await announceBlockers(
      { store, notify: notifications, log: bb.log },
      thread,
      blockers,
    );
  };

  const announceQuestionsOf = async (
    blockers: readonly NewBlocker[],
  ): Promise<void> => {
    const byThread = new Map<string, NewBlocker[]>();
    for (const blocker of blockers) {
      const found = byThread.get(blocker.threadId);
      if (found === undefined) byThread.set(blocker.threadId, [blocker]);
      else found.push(blocker);
    }
    for (const [threadId, threadBlockers] of byThread) {
      const title = await threadTitles.title(threadId).catch(() => null);
      await announceQuestions({ id: threadId, title }, threadBlockers);
    }
  };

  const extraction: ExtractionDeps = {
    store,
    model: createThreadModelClient(bb),
    focus,
    models: () => readExtractionModels(settings),
    log: bb.log,
    archived: archivedThread,
  };

  const verification = createClaimVerifier({
    store,
    threads: createSdkVerifierThreads(bb, {
      model: async () => (await readExtractionModels(settings)).unfocused,
    }),
    log: bb.log,
    shelved: shelvedIds,
    pushes: createVerifiedPushes({
      store,
      notify: notifications,
      log: bb.log,
      shelved: shelvedIds,
      threadTitle: (threadId) => threadTitles.title(threadId),
    }),
    changed: () => {
      bb.realtime.publish(INBOX_CHANNEL, { changed: "items" });
    },
  });

  const idle = createIdleHandler({
    pluginId: bb.pluginId,
    extraction,
    notifications,
    verification,
    pickers,
    log: bb.log,
    queue: threadQueue,
  });

  const filingHost = createFilingHostClient(bb);
  const workspaces = createSdkWorkspaceSource(bb);
  const filing = createFindFiler({
    store,
    host: filingHost,
    worlds: createWorldSource({
      host: filingHost,
      workspaces,
      substrateDir: () => readSubstrateDir(settings),
      log: bb.log,
    }),
    threads: threadTitles,
    settings: { get: () => readFilingSettings(settings) },
    log: bb.log,
    changed: () => {
      bb.realtime.publish(INBOX_CHANNEL, { changed: "items" });
    },
  });

  const answers = createAnswerQueue({
    delivery: createSdkAnswerDelivery(bb),
    store,
    log: bb.log,
    changed: () => {
      bb.realtime.publish(INBOX_CHANNEL, { changed: "answers" });
    },
  });
  bb.onDispose(() => {
    answers.dispose();
  });

  const prHost = createPrHostClient(bb);
  const pullRequests = createPrRefresher({
    threads: () => listInboxThreads({ bb, store, pluginId: bb.pluginId }),
    linked: async () => {
      const items = await store.listItems({ kinds: ["pr"], status: "open" });
      return items.flatMap((item) =>
        item.pullRequest === undefined
          ? []
          : [
              {
                itemId: item.id,
                threadId: item.threadId,
                ref: item.pullRequest,
              },
            ],
      );
    },
    discover: (threads) =>
      discoverPullRequests(
        { workspaces, host: prHost, log: bb.log },
        threads,
      ),
    discoverLinked: (linked) =>
      discoverLinkedPullRequests(
        { workspaces, host: prHost, log: bb.log },
        linked,
      ),
    reconcile: (found) => reconcilePullRequests({ store }, found),
    log: bb.log,
    changed: () => {
      bb.realtime.publish(INBOX_CHANNEL, { changed: "items" });
    },
  });
  const prActions = createPrActions({
    store,
    workspaces,
    threads: createSdkThreadTitles(bb),
    starter: createSdkPrChildStarter(bb),
    log: bb.log,
    changed: () => {
      bb.realtime.publish(INBOX_CHANNEL, { changed: "items" });
    },
  });

  const publishInbox = (): void => {
    bb.realtime.publish(INBOX_CHANNEL, { changed: "items" });
  };

  const liveThreads = createSdkLiveThreads(bb, bb.pluginId);
  const git = createGitHostClient(bb);
  const workspacesInGit = createWorkspaceReader({
    workspaces,
    git,
    log: bb.log,
  });
  const sweepModel = createThreadModelClient(bb, {
    title: "thread-inbox sweep",
    purpose: "thread-inbox-sweep",
  });
  const sweep = createSweep({
    store,
    live: liveThreads,
    shelf,
    facts: createSweepFacts({
      reader: workspacesInGit,
      git,
      later: createSdkLaterThreads(bb),
      store,
      log: bb.log,
    }),
    workspace: workspacesInGit,
    stale: createModelStaleJudge({
      model: sweepModel,
      models: () => readExtractionModels(settings),
      log: bb.log,
    }),
    held: createModelHeldReasons({
      model: sweepModel,
      models: () => readExtractionModels(settings),
      log: bb.log,
    }),
    log: bb.log,
    changed: publishInbox,
  });
  const press = createThreadPress({
    store,
    threads: liveThreads,
    shelf,
    log: bb.log,
    onUnshelved: () => {
      verification.start();
    },
    changed: publishInbox,
  });

  const extractionCatchUp = createExtractionCatchUp({
    source: createSdkThreadSource(bb, bb.pluginId),
    store,
    extraction,
    attempts: {
      read: () => readExtractionAttempts(bb),
      write: (next) => writeExtractionAttempts(bb, next),
    },
    shelved: shelvedIds,
    queue: threadQueue,
    log: bb.log,
  });

  const catchUpUnextracted = async (): Promise<void> => {
    const report = await extractionCatchUp();
    if (report.readThreadIds.length === 0) return;
    await sweep.refreshHeld(report.readThreadIds);
    publishInbox();
    verification.start();
  };

  const runCatchUp = async (): Promise<void> => {
    try {
      if (!(await hasRunBackfill(bb))) return;
      await catchUpUnextracted();
    } catch (error: unknown) {
      bb.log.warn(
        `thread-inbox could not catch up on unread threads: ${errorMessage(error)}`,
      );
    }
  };

  const refreshHeldEntries = async (): Promise<void> => {
    try {
      await sweep.refreshHeld();
    } catch (error: unknown) {
      bb.log.warn(
        `thread-inbox could not re-check the threads it holds back: ${errorMessage(error)}`,
      );
    }
  };

  bb.events.on("thread.idle", async ({ thread, lastAssistantText }) => {
    const shelved = await shelf.shelved(new Map()).catch(() => null);
    if (shelved === null || !shelved.has(thread.id)) {
      await idle({ thread, lastAssistantText });
    }
    bb.realtime.publish(INBOX_CHANNEL, { changed: "items" });
  });

  const recordQuestions = async (thread: {
    id: string;
    title: string | null;
    titleFallback?: string | null;
  }): Promise<void> => {
    const outcome = await pickers.sync(thread.id);
    await announceQuestions(
      { id: thread.id, title: thread.title ?? thread.titleFallback ?? null },
      outcome.newBlockers,
    );
  };

  bb.events.on("interaction.pending", async ({ thread, interaction }) => {
    if (!isInboxThread(thread, bb.pluginId)) return;
    if (parsePicker(interaction) === undefined) return;
    try {
      await recordQuestions(thread);
    } catch (error: unknown) {
      bb.log.warn(
        `thread-inbox could not record ${thread.id}'s question picker: ${errorMessage(error)}`,
      );
    }
  });

  bb.events.on("thread.active", async ({ thread }) => {
    if (!isInboxThread(thread, bb.pluginId)) return;
    try {
      await recordQuestions(thread);
    } catch (error: unknown) {
      bb.log.warn(
        `thread-inbox could not reconcile ${thread.id}'s question pickers: ${errorMessage(error)}`,
      );
    }
  });

  bb.events.on("thread.archived", async ({ thread }) => {
    await threadQueue.run(thread.id, () =>
      closeItemsForArchivedThread(
        { store, log: bb.log },
        { id: thread.id, title: thread.title },
      ),
    );
    bb.realtime.publish(INBOX_CHANNEL, { changed: "items" });
  });

  bb.events.on("thread.unarchived", async ({ thread }) => {
    await threadQueue.run(thread.id, () =>
      reopenItemsForUnarchivedThread(
        { store, log: bb.log },
        { id: thread.id, title: thread.title },
      ),
    );
    bb.realtime.publish(INBOX_CHANNEL, { changed: "items" });
  });

  bb.rpc.register(inboxRpcContract, {
    items_list: async (query) =>
      toJson({ items: await store.listItems(query) }),
    threads_list: async () =>
      toJson({
        threads: await listInboxThreads({ bb, store, pluginId: bb.pluginId }),
      }),
    changelog_list: async (query) =>
      toJson({ events: await store.listEvents(query) }),
    focus_report: (report) => {
      focus.report(report);
      return toJson({ focusedThreadIds: focus.focusedThreadIds() });
    },
    answer_send: async (press) =>
      toJson({ pending: await answers.press(press) }),
    answer_undo: async ({ itemId }) =>
      toJson({ undone: await answers.undo(itemId) }),
    answers_pending: async (query) =>
      toJson({ answers: answers.pending(query) }),
    find_destinations: async (query) =>
      toJson({ destinations: await filing.destinations(query) }),
    find_file: async (input) => toJson({ filed: await filing.file(input) }),
    prs_list: async (query) => toJson(await pullRequests.list(query)),
    pr_action: async (input) => toJson(await prActions.press(input)),
    sweep_state: async () => {
      const state = await readSweepState(bb);
      return toJson({
        ranAt: state.ranAt,
        held: state.held,
        resurfacing: state.resurfacing,
      });
    },
    thread_press: async (input) => {
      try {
        return toJson(await press.press(input));
      } catch (error: unknown) {
        throw refusalFor(error);
      }
    },
  });

  const backfill = createBackfill({
    source: createSdkThreadSource(bb, bb.pluginId),
    extraction,
    pickers,
    queue: threadQueue,
    verification,
    log: bb.log,
  });

  bb.onInstall(async () => {
    await backfill();
    await markBackfillRan(bb);
  });

  bb.background.service("backfill", {
    async start() {
      try {
        if (await hasRunBackfill(bb)) return;
        await backfill();
        await markBackfillRan(bb);
      } catch (error: unknown) {
        bb.log.warn(`thread-inbox backfill failed: ${errorMessage(error)}`);
      }
    },
  });

  bb.background.service("extraction-catch-up", {
    async start() {
      await refreshHeldEntries();
      await runCatchUp();
    },
  });

  bb.background.schedule("extraction-catch-up", "*/20 * * * *", runCatchUp);

  bb.background.service("picker-reconcile", {
    async start() {
      try {
        const threads = await createSdkThreadSource(
          bb,
          bb.pluginId,
        ).listOpenThreads();
        const report = await pickers.reconcile(
          threads.map((thread) => thread.id),
        );
        bb.log.info(
          `thread-inbox pickers: ${String(report.created)} recorded, ${String(report.closed)} closed, ${String(report.failed)} unreadable, across ${String(report.threads)} open threads`,
        );
      } catch (error: unknown) {
        bb.log.warn(
          `thread-inbox question pickers failed: ${errorMessage(error)}`,
        );
      }
    },
  });

  bb.background.schedule("picker-reconcile", "*/5 * * * *", async () => {
    try {
      const report = await pickers.reconcile();
      if (report.created + report.closed + report.updated === 0) return;
      bb.log.info(
        `thread-inbox pickers: ${String(report.created)} recorded, ${String(report.updated)} refreshed, ${String(report.closed)} closed`,
      );
      await announceQuestionsOf(report.newBlockers);
    } catch (error: unknown) {
      bb.log.warn(
        `thread-inbox question pickers failed: ${errorMessage(error)}`,
      );
    }
  });

  bb.background.service("verification", {
    async start() {
      try {
        await verification.verifyPending();
      } catch (error: unknown) {
        bb.log.warn(`thread-inbox premise checks failed: ${errorMessage(error)}`);
      }
    },
  });

  const recoverStalledVerifications = async (): Promise<void> => {
    try {
      await verification.recoverStalled();
    } catch (error: unknown) {
      bb.log.warn(
        `thread-inbox could not settle checks a previous run left behind: ${errorMessage(error)}`,
      );
    }
  };

  bb.background.service("verification-recovery", {
    async start() {
      await recoverStalledVerifications();
    },
  });

  bb.background.schedule("verification-recovery", "*/10 * * * *", () =>
    recoverStalledVerifications(),
  );

  bb.background.service("pull-requests", {
    async start() {
      try {
        await pullRequests.list({ refresh: true });
      } catch (error: unknown) {
        bb.log.warn(
          `thread-inbox pull request check failed: ${errorMessage(error)}`,
        );
      }
    },
  });

  bb.background.schedule("daily-sweep", "17 4 * * *", async () => {
    const report = await sweep.run();
    bb.log.info(
      `thread-inbox sweep: closed ${String(report.staleClosed)} stale item${report.staleClosed === 1 ? "" : "s"}, archived ${String(report.archived.length)} thread${report.archived.length === 1 ? "" : "s"}, held ${String(report.held.length)}, resurfaced ${String(report.resurfaced.length)}`,
    );
  });

  bb.log.info("thread-inbox ready");
}

function refusalFor(error: unknown): unknown {
  if (!(error instanceof PressError)) return error;
  const code =
    error.code === "thread-missing"
      ? "not_found"
      : error.code === "nothing-to-nudge"
        ? "invalid"
        : "conflict";
  return new experimental_PluginRpcRefusal({ code, message: error.message });
}
