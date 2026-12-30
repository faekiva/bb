import type { BbPluginApi } from "@get-bb/plugin-sdk";
import {
  handoffCommand,
  ladderReset,
  nudgeText,
  planNudge,
  usagePercent,
  type NudgeRung,
} from "./policy.js";
import {
  clearNudgeRecord,
  readNudgeRecord,
  writeNudgeRecord,
} from "./state.js";
import type { PluginThread, ThreadContextUsage } from "./types.js";

export interface ConsiderThreadArgs {
  bb: BbPluginApi;
  thread: PluginThread;
  bands: readonly number[];
  allowStartingTurn: boolean;
  nowMs: number;
}

export type ConsiderOutcome =
  | {
      kind: "nudged";
      band: number | null;
      percentUsed: number;
      rung: NudgeRung;
    }
  | {
      kind: "skipped";
      reason:
        | "not-runnable"
        | "no-usage"
        | "below-first-band"
        | "already-nudged"
        | "delivery-failed";
    };

function bandsCoveredBy(
  bands: readonly number[],
  band: number,
  sentBands: readonly number[],
): number[] {
  return [
    ...new Set([...sentBands, ...bands.filter((crossed) => crossed <= band)]),
  ];
}

export function canDeliver(
  thread: PluginThread,
  allowStartingTurn: boolean,
): boolean {
  if (thread.archivedAt !== null || thread.deletedAt !== null) return false;
  if (thread.status === "active") return true;
  if (thread.status !== "idle") return false;
  if (!allowStartingTurn) return false;
  if (thread.visibility !== "visible") return false;
  return thread.queuedMessageCount === 0;
}

export function rungForUsage(
  percentUsed: number,
  bands: readonly number[],
): { band: number | null; rung: NudgeRung } {
  const plan = planNudge({ percentUsed, bands, sentBands: [] });
  if (plan.kind === "nudge") return { band: plan.band, rung: plan.rung };
  return { band: null, rung: bands.length === 1 ? "handoff" : "plan" };
}

interface Reminder {
  band: number | null;
  rung: NudgeRung;
  text: string;
}

export async function considerThread(
  args: ConsiderThreadArgs,
): Promise<ConsiderOutcome> {
  const { bb, thread, bands, allowStartingTurn, nowMs } = args;
  if (!canDeliver(thread, allowStartingTurn)) {
    return { kind: "skipped", reason: "not-runnable" };
  }
  const usage = await readUsage(bb, thread);
  const percentUsed = usagePercent(usage);
  if (percentUsed === null || usage === null) {
    return { kind: "skipped", reason: "no-usage" };
  }

  const record = await readNudgeRecord(bb.storage.kv, thread.id);
  const rewound =
    record !== null && ladderReset(record.lastPercentUsed, percentUsed);
  if (rewound) await clearNudgeRecord(bb.storage.kv, thread.id);
  const sentBands = record === null || rewound ? [] : record.sentBands;

  const plan = planNudge({ percentUsed, bands, sentBands });
  if (plan.kind === "none") {
    return { kind: "skipped", reason: plan.reason };
  }

  const sent = await sendReminder(bb, thread, {
    band: plan.band,
    rung: plan.rung,
    text: nudgeText({
      percentUsed,
      usedTokens: usage.usedTokens,
      windowTokens: usage.modelContextWindow,
      estimated: usage.estimated,
      rung: plan.rung,
      command: await handoffCommandForThread(bb, thread),
    }),
  });
  if (!sent) return { kind: "skipped", reason: "delivery-failed" };

  await writeNudgeRecord(bb.storage.kv, thread.id, {
    sentBands: bandsCoveredBy(bands, plan.band, sentBands),
    lastPercentUsed: percentUsed,
    lastNudgeAt: nowMs,
  });
  bb.log.info(
    `Nudged ${thread.id} at ${percentUsed.toFixed(0)}% used (${String(plan.band)}% band, ${plan.rung}).`,
  );
  return { kind: "nudged", band: plan.band, percentUsed, rung: plan.rung };
}

export async function deliverReminderNow(args: {
  bb: BbPluginApi;
  thread: PluginThread;
  bands: readonly number[];
  nowMs: number;
}): Promise<ConsiderOutcome> {
  const { bb, thread, bands, nowMs } = args;
  if (!canDeliver(thread, true)) {
    return { kind: "skipped", reason: "not-runnable" };
  }
  const usage = await readUsage(bb, thread);
  const percentUsed = usagePercent(usage);
  if (percentUsed === null || usage === null) {
    return { kind: "skipped", reason: "no-usage" };
  }
  const { band, rung } = rungForUsage(percentUsed, bands);
  const sent = await sendReminder(bb, thread, {
    band,
    rung,
    text: nudgeText({
      percentUsed,
      usedTokens: usage.usedTokens,
      windowTokens: usage.modelContextWindow,
      estimated: usage.estimated,
      rung,
      command: await handoffCommandForThread(bb, thread),
    }),
  });
  if (!sent) return { kind: "skipped", reason: "delivery-failed" };

  const record = await readNudgeRecord(bb.storage.kv, thread.id);
  const rewound =
    record !== null && ladderReset(record.lastPercentUsed, percentUsed);
  const previous = record === null || rewound ? [] : record.sentBands;
  await writeNudgeRecord(bb.storage.kv, thread.id, {
    sentBands: band === null ? previous : bandsCoveredBy(bands, band, previous),
    lastPercentUsed: percentUsed,
    lastNudgeAt: nowMs,
  });
  bb.log.info(
    `Delivered a manual reminder to ${thread.id} at ${percentUsed.toFixed(0)}% used.`,
  );
  return { kind: "nudged", band, percentUsed, rung };
}

export async function readUsage(
  bb: BbPluginApi,
  thread: PluginThread,
): Promise<ThreadContextUsage | null> {
  const result = await bb.sdk.threads.context({ threadId: thread.id });
  return result.usage;
}

export async function handoffCommandForThread(
  bb: BbPluginApi,
  thread: PluginThread,
): Promise<string> {
  try {
    const execution = await bb.sdk.threads.defaultExecutionOptions({
      threadId: thread.id,
    });
    return handoffCommand(thread, execution);
  } catch (error) {
    bb.log.warn(
      `Could not resolve execution options for ${thread.id}: ${String(error)}`,
    );
    return handoffCommand(thread);
  }
}

async function sendReminder(
  bb: BbPluginApi,
  thread: PluginThread,
  reminder: Reminder,
): Promise<boolean> {
  try {
    await bb.sdk.threads.send({
      threadId: thread.id,
      mode: "auto",
      input: [
        {
          type: "text",
          text: reminder.text,
          mentions: [],
          visibility: "agent-only",
        },
      ],
    });
    return true;
  } catch (error) {
    bb.log.warn(
      `Could not deliver a context reminder to ${thread.id}: ${String(error)}`,
    );
    return false;
  }
}
