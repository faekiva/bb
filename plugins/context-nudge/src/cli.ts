import {
  PluginCliError,
  cliCommand,
  defineCli,
  type BbPluginApi,
  type PluginCliContext,
  type PluginCliResult,
} from "@get-bb/plugin-sdk";
import {
  deliverReminderNow,
  handoffCommandForThread,
  readUsage,
} from "./nudges.js";
import { planNudge, usagePercent } from "./policy.js";
import { readNudgeRecord } from "./state.js";

const JSON_OPTION = {
  type: "boolean",
  description: "Emit machine-readable JSON",
} as const;

const THREAD_ID_POSITIONAL = {
  name: "thread-id",
  description: "Thread to act on; defaults to this thread",
} as const;

function formatBands(bands: readonly number[]): string {
  return bands.map((band) => `${String(band)}%`).join(" / ");
}

function requiredThreadId(
  requested: string | undefined,
  context: PluginCliContext,
  command: "status" | "send",
): string {
  const threadId = requested ?? context.threadId;
  if (threadId === undefined) {
    throw new PluginCliError(
      `A thread id is required: bb context-nudge ${command} <thread-id>`,
      { code: "missing_thread_id", exitCode: 2 },
    );
  }
  return threadId;
}

export type RunExclusive = <T>(
  threadId: string,
  task: () => Promise<T>,
) => Promise<T>;

export function registerContextNudgeCli(
  bb: BbPluginApi,
  bands: () => readonly number[],
  runExclusive: RunExclusive,
): void {
  bb.cli.register(
    defineCli({
      name: "context-nudge",
      summary: "Inspect and deliver context-window reminders for a thread",
      description:
        "A reminder is an agent-only message that tells the model how full its context window is and asks it to plan, write down, or perform a handoff. The plugin sends them automatically when a thread crosses a band of the ladder.",
      usageErrorExitCode: 2,
      commands: {
        status: cliCommand({
          summary: "Show a thread's usage, ladder state, and owed reminder",
          positionals: [THREAD_ID_POSITIONAL],
          options: { json: JSON_OPTION },
          async run(input, context): Promise<PluginCliResult> {
            const threadId = requiredThreadId(
              input.positionals["thread-id"],
              context,
              "status",
            );
            const thread = await bb.sdk.threads.get({ threadId });
            const usage = await readUsage(bb, thread);
            const percentUsed = usagePercent(usage);
            const record = await readNudgeRecord(bb.storage.kv, threadId);
            const plan =
              percentUsed === null
                ? null
                : planNudge({
                    percentUsed,
                    bands: bands(),
                    sentBands: record?.sentBands ?? [],
                  });
            if (input.options.json) {
              return {
                exitCode: 0,
                stdout: `${JSON.stringify(
                  {
                    threadId,
                    status: thread.status,
                    usage,
                    percentUsed,
                    bands: bands(),
                    sentBands: record?.sentBands ?? [],
                    lastPercentUsed: record?.lastPercentUsed ?? null,
                    lastNudgeAt: record?.lastNudgeAt ?? null,
                    handoffCommand: await handoffCommandForThread(bb, thread),
                    due:
                      plan === null
                        ? null
                        : plan.kind === "nudge"
                          ? { band: plan.band, rung: plan.rung }
                          : { band: null, reason: plan.reason },
                  },
                  null,
                  2,
                )}\n`,
              };
            }
            const lines = [`Thread: ${threadId} (${thread.status})`];
            if (usage === null || percentUsed === null) {
              lines.push("Context usage: not reported by the provider yet.");
            } else {
              const count = (value: number) => value.toLocaleString("en-US");
              lines.push(
                `Context usage: ${percentUsed.toFixed(1)}% used (${count(usage.usedTokens)} of ${count(usage.modelContextWindow)} tokens, ${usage.estimated ? "estimated" : "reported"})`,
              );
            }
            lines.push(`Ladder: ${formatBands(bands())}`);
            lines.push(`Handoff: ${await handoffCommandForThread(bb, thread)}`);
            lines.push(
              record === null || record.sentBands.length === 0
                ? "Reminders sent: none"
                : `Reminders sent: ${formatBands(record.sentBands)}`,
            );
            if (plan !== null) {
              lines.push(
                plan.kind === "nudge"
                  ? `Due now: ${formatBands([plan.band])} band (${plan.rung}).`
                  : `Due now: none (${plan.reason}).`,
              );
            }
            return { exitCode: 0, stdout: `${lines.join("\n")}\n` };
          },
        }),
        send: cliCommand({
          summary: "Deliver a context reminder now, ignoring the ladder",
          positionals: [THREAD_ID_POSITIONAL],
          options: { json: JSON_OPTION },
          async run(input, context): Promise<PluginCliResult> {
            const threadId = requiredThreadId(
              input.positionals["thread-id"],
              context,
              "send",
            );
            const thread = await bb.sdk.threads.get({ threadId });
            const outcome = await runExclusive(threadId, () =>
              deliverReminderNow({
                bb,
                thread,
                bands: bands(),
                nowMs: Date.now(),
              }),
            );
            if (input.options.json) {
              return {
                exitCode: 0,
                stdout: `${JSON.stringify({ threadId, outcome }, null, 2)}\n`,
              };
            }
            if (outcome.kind === "skipped") {
              throw new PluginCliError(
                `No reminder sent to ${threadId}: ${outcome.reason}.`,
                {
                  code: "reminder_not_sent",
                  hint: "A reminder needs a running or idle, visible thread whose provider reports context usage.",
                },
              );
            }
            return {
              exitCode: 0,
              stdout: `Reminded ${threadId} at ${outcome.percentUsed.toFixed(1)}% used (${outcome.rung}).\n`,
            };
          },
        }),
        bands: cliCommand({
          summary: "Show the configured ladder",
          options: { json: JSON_OPTION },
          async run(input): Promise<PluginCliResult> {
            const ladder = bands();
            if (input.options.json) {
              return {
                exitCode: 0,
                stdout: `${JSON.stringify({ bands: ladder }, null, 2)}\n`,
              };
            }
            return { exitCode: 0, stdout: `${formatBands(ladder)}\n` };
          },
        }),
      },
    }),
  );
}
