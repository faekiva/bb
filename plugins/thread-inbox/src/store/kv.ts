import type { BbPluginApi } from "@get-bb/plugin-sdk";

type PluginStorage = Pick<BbPluginApi, "storage">;

export const BACKFILL_MARKER = "backfill:v1";

export async function hasRunBackfill(bb: PluginStorage): Promise<boolean> {
  return (await bb.storage.kv.get<boolean>(BACKFILL_MARKER)) === true;
}

export async function markBackfillRan(bb: PluginStorage): Promise<void> {
  await bb.storage.kv.set(BACKFILL_MARKER, true);
}
