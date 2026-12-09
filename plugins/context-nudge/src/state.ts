import type { PluginKvStorage } from "@get-bb/plugin-sdk";

export interface ThreadNudgeRecord {
  sentBands: number[];
  lastPercentUsed: number;
  lastNudgeAt: number;
}

export function nudgeRecordKey(threadId: string): string {
  return `thread:${threadId}`;
}

export async function readNudgeRecord(
  kv: PluginKvStorage,
  threadId: string,
): Promise<ThreadNudgeRecord | null> {
  const stored = await kv.get<ThreadNudgeRecord>(nudgeRecordKey(threadId));
  if (typeof stored !== "object" || stored === null) return null;
  const { sentBands, lastPercentUsed, lastNudgeAt } = stored;
  if (!Array.isArray(sentBands)) return null;
  if (typeof lastPercentUsed !== "number") return null;
  if (typeof lastNudgeAt !== "number") return null;
  return { sentBands, lastPercentUsed, lastNudgeAt };
}

export async function writeNudgeRecord(
  kv: PluginKvStorage,
  threadId: string,
  record: ThreadNudgeRecord,
): Promise<void> {
  await kv.set(nudgeRecordKey(threadId), record);
}

export async function clearNudgeRecord(
  kv: PluginKvStorage,
  threadId: string,
): Promise<void> {
  await kv.delete(nudgeRecordKey(threadId));
}
