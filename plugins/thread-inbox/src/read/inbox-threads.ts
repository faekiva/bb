import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import type { InboxStore } from "../store/types.js";

const PAGE_SIZE = 100;

export const inboxThreadSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  parentThreadId: z.string().min(1).nullable(),
  shelved: z.boolean(),
});
export type InboxThread = z.infer<typeof inboxThreadSchema>;

export const inboxThreadQuerySchema = z.object({}).strict();

export interface InboxThreadDeps {
  bb: Pick<BbPluginApi, "sdk">;
  store: Pick<InboxStore, "listEvents">;
  pluginId: string;
}

export function displayTitle(thread: {
  id: string;
  title: string | null;
  titleFallback: string | null;
}): string {
  return thread.title || thread.titleFallback || thread.id;
}

export async function shelvedThreadIds(
  store: Pick<InboxStore, "listEvents">,
): Promise<ReadonlySet<string>> {
  const events = await store.listEvents({
    kinds: ["thread-shelved", "thread-unshelved"],
  });
  const seen = new Set<string>();
  const shelved = new Set<string>();
  for (const event of events) {
    if (seen.has(event.threadId)) continue;
    seen.add(event.threadId);
    if (event.kind === "thread-shelved") shelved.add(event.threadId);
  }
  return shelved;
}

export async function listInboxThreads(
  deps: InboxThreadDeps,
): Promise<InboxThread[]> {
  const shelved = await shelvedThreadIds(deps.store);
  const threads: InboxThread[] = [];
  for (let offset = 0; ; offset += PAGE_SIZE) {
    const page = await deps.bb.sdk.threads.list({
      archived: false,
      includeHidden: true,
      limit: PAGE_SIZE,
      offset,
    });
    for (const thread of page) {
      if (thread.originPluginId === deps.pluginId) continue;
      threads.push({
        id: thread.id,
        title: displayTitle(thread),
        parentThreadId: thread.parentThreadId,
        shelved: shelved.has(thread.id),
      });
    }
    if (page.length < PAGE_SIZE) return threads;
  }
}
