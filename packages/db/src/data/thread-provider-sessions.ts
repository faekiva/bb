import { and, eq, isNotNull, isNull, sql } from "drizzle-orm";
import type { DbQueryConnection } from "../connection.js";
import { events, threads } from "../schema.js";

export interface ThreadProviderSessions {
  threadId: string;
  providerThreadIds: string[];
}

export function listVisibleThreadIds(db: DbQueryConnection): string[] {
  return db
    .select({ id: threads.id })
    .from(threads)
    .where(and(isNull(threads.deletedAt), sql`${threads.visibility} = 'visible'`))
    .all()
    .map(({ id }) => id);
}

export function listThreadProviderSessions(
  db: DbQueryConnection,
  threadIds: readonly string[],
): ThreadProviderSessions[] {
  const rows = db
    .selectDistinct({
      threadId: events.threadId,
      providerThreadId: events.providerThreadId,
    })
    .from(sql`json_each(${JSON.stringify(threadIds)}) AS requested`)
    .crossJoin(events)
    .where(
      and(
        eq(events.threadId, sql`requested.value`),
        eq(events.type, "thread/identity"),
        isNotNull(events.providerThreadId),
      ),
    )
    .all();
  const byThread = new Map<string, string[]>();
  for (const { threadId, providerThreadId } of rows) {
    if (providerThreadId === null) continue;
    const sessions = byThread.get(threadId);
    if (sessions === undefined) byThread.set(threadId, [providerThreadId]);
    else sessions.push(providerThreadId);
  }
  return [...byThread].map(([threadId, providerThreadIds]) => ({
    threadId,
    providerThreadIds,
  }));
}
