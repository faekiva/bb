import type { BbPluginApi } from "@get-bb/plugin-sdk";
import {
  EMPTY_SWEEP_STATE,
  type StoredSweepState,
  storedSweepStateSchema,
} from "../sweep/types.js";

type PluginStorage = Pick<BbPluginApi, "storage">;

export const BACKFILL_MARKER = "backfill:v1";
export const SWEEP_STATE_KEY = "sweep:v1";

export async function hasRunBackfill(bb: PluginStorage): Promise<boolean> {
  return (await bb.storage.kv.get<boolean>(BACKFILL_MARKER)) === true;
}

export async function markBackfillRan(bb: PluginStorage): Promise<void> {
  await bb.storage.kv.set(BACKFILL_MARKER, true);
}

export async function readSweepState(
  bb: PluginStorage,
): Promise<StoredSweepState> {
  const stored = await bb.storage.kv.get<unknown>(SWEEP_STATE_KEY);
  const parsed = storedSweepStateSchema.safeParse(stored);
  return parsed.success ? parsed.data : EMPTY_SWEEP_STATE;
}

export async function writeSweepState(
  bb: PluginStorage,
  state: StoredSweepState,
): Promise<void> {
  await bb.storage.kv.set(SWEEP_STATE_KEY, storedSweepStateSchema.parse(state));
}
