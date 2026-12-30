import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { registerContextNudgeCli } from "./src/cli.js";
import { considerThread } from "./src/nudges.js";
import {
  BAND_LADDER_SETTING_DEFAULT,
  DEFAULT_BAND_LADDER,
  parseBandLadder,
} from "./src/policy.js";
import { KeyedSerialExecutor } from "./src/serialize.js";
import { clearNudgeRecord } from "./src/state.js";

export const SAMPLE_INTERVAL_MS = 30_000;

export default async function plugin(bb: BbPluginApi): Promise<void> {
  const settings = bb.settings.define({
    enabled: {
      type: "boolean",
      label: "Send context reminders",
      description:
        "Off stops every reminder in every thread; the ladder and per-thread state stay where they are.",
      default: true,
    },
    bands: {
      type: "string",
      label: "Ladder",
      description:
        "Percentages of the context window used that trigger a reminder, ascending and comma-separated. The first asks the agent to keep a handoff in mind, the last asks for the handoff itself.",
      experimental_schema: z
        .string()
        .max(64)
        .refine((value) => parseBandLadder(value) !== null, {
          message:
            "Use ascending, comma-separated percentages of the context window used, such as 20,40,60",
        }),
      default: BAND_LADDER_SETTING_DEFAULT,
    },
  });
  const initial = await settings.get();
  let enabled = initial.enabled;
  let bands = parseBandLadder(initial.bands) ?? [...DEFAULT_BAND_LADDER];
  settings.onChange((next) => {
    enabled = next.enabled;
    bands = parseBandLadder(next.bands) ?? [...DEFAULT_BAND_LADDER];
  });

  const lastSampleAt = new Map<string, number>();
  const reminders = new KeyedSerialExecutor();

  const check = (
    thread: Parameters<typeof considerThread>[0]["thread"],
    allowStartingTurn: boolean,
  ): Promise<void> =>
    reminders.run(thread.id, async () => {
      if (!enabled) return;
      try {
        await considerThread({
          bb,
          thread,
          bands,
          allowStartingTurn,
          nowMs: Date.now(),
        });
      } catch (error) {
        bb.log.warn(
          `Context reminder check failed for ${thread.id}: ${String(error)}`,
        );
      }
    });

  bb.events.on("experimental_thread.events", ({ thread }) => {
    const now = Date.now();
    const previous = lastSampleAt.get(thread.id) ?? 0;
    if (now - previous < SAMPLE_INTERVAL_MS) return;
    lastSampleAt.set(thread.id, now);
    void check(thread, false);
  });

  bb.events.on("thread.idle", ({ thread }) => {
    lastSampleAt.delete(thread.id);
    void check(thread, true);
  });

  bb.events.on("thread.archived", async ({ thread }) => {
    lastSampleAt.delete(thread.id);
    await clearNudgeRecord(bb.storage.kv, thread.id);
  });

  bb.events.on("thread.deleted", async ({ thread }) => {
    lastSampleAt.delete(thread.id);
    await clearNudgeRecord(bb.storage.kv, thread.id);
  });

  registerContextNudgeCli(
    bb,
    () => bands,
    (threadId, task) => reminders.run(threadId, task),
  );
}
