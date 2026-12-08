import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import {
  EMPTY_SWEEP_STATE,
  type StoredSweepState,
  storedSweepStateSchema,
} from "../sweep/types.js";

type PluginStorage = Pick<BbPluginApi, "storage">;

export const BACKFILL_MARKER = "backfill:v1";
export const SWEEP_STATE_KEY = "sweep:v1";
export const EXTRACTION_ATTEMPTS_KEY = "extraction-attempts:v1";

const EXTRACTION_ATTEMPT_LIMIT = 400;

const extractionAttemptSchema = z.object({
  reply: z.string().min(1).optional(),
  failures: z.number().int().positive().optional(),
  retryAt: z.string().min(1).optional(),
  at: z.string().min(1),
});

const extractionAttemptsSchema = z.record(z.string(), extractionAttemptSchema);

export type ExtractionAttempts = z.infer<typeof extractionAttemptsSchema>;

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

export async function readExtractionAttempts(
  bb: PluginStorage,
): Promise<ExtractionAttempts> {
  const stored = await bb.storage.kv.get<unknown>(EXTRACTION_ATTEMPTS_KEY);
  const parsed = extractionAttemptsSchema.safeParse(stored);
  return parsed.success ? parsed.data : {};
}

export async function writeExtractionAttempts(
  bb: PluginStorage,
  attempts: Readonly<
    Record<
      string,
      { reply?: string; failures?: number; retryAt?: string; at: string }
    >
  >,
): Promise<void> {
  const kept = Object.entries(attempts)
    .sort((left, right) => right[1].at.localeCompare(left[1].at))
    .slice(0, EXTRACTION_ATTEMPT_LIMIT);
  await bb.storage.kv.set(
    EXTRACTION_ATTEMPTS_KEY,
    extractionAttemptsSchema.parse(Object.fromEntries(kept)),
  );
}
