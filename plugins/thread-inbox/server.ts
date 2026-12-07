import { type BbPluginApi } from "@get-bb/plugin-sdk";
import { errorMessage } from "./src/errors.js";
import { type ExtractionDeps } from "./src/extraction/extract.js";
import { createFocusRegistry } from "./src/focus.js";
import {
  closeItemsForArchivedThread,
  reopenItemsForUnarchivedThread,
} from "./src/lifecycle/archive.js";
import { createBackfill } from "./src/lifecycle/backfill.js";
import { createIdleHandler } from "./src/lifecycle/idle.js";
import { createThreadModelClient } from "./src/model/client.js";
import { inboxRpcContract, toJson } from "./src/rpc.js";
import { readExtractionModels, settingsDescriptors } from "./src/settings.js";
import { hasRunBackfill, markBackfillRan } from "./src/store/kv.js";
import { openPluginStorage } from "./src/store/plugin-storage.js";
import { createSdkThreadSource } from "./src/threads.js";

export default async function plugin(bb: BbPluginApi) {
  const store = openPluginStorage(bb);
  const focus = createFocusRegistry();
  const settings = bb.settings.define(settingsDescriptors);

  const extraction: ExtractionDeps = {
    store,
    model: createThreadModelClient(bb),
    focus,
    models: () => readExtractionModels(settings),
    log: bb.log,
  };

  const idle = createIdleHandler({
    pluginId: bb.pluginId,
    extraction,
    log: bb.log,
  });

  bb.events.on("thread.idle", async ({ thread, lastAssistantText }) => {
    await idle({ thread, lastAssistantText });
  });

  bb.events.on("thread.archived", async ({ thread }) => {
    await closeItemsForArchivedThread(
      { store, log: bb.log },
      { id: thread.id, title: thread.title },
    );
  });

  bb.events.on("thread.unarchived", async ({ thread }) => {
    await reopenItemsForUnarchivedThread(
      { store, log: bb.log },
      { id: thread.id, title: thread.title },
    );
  });

  bb.rpc.register(inboxRpcContract, {
    items_list: async (query) =>
      toJson({ items: await store.listItems(query) }),
    changelog_list: async (query) =>
      toJson({ events: await store.listEvents(query) }),
    focus_report: (report) => {
      focus.report(report);
      return toJson({ focusedThreadIds: focus.focusedThreadIds() });
    },
  });

  const backfill = createBackfill({
    source: createSdkThreadSource(bb, bb.pluginId),
    extraction,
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

  bb.log.info("thread-inbox ready");
}
