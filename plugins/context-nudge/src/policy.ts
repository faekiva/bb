export const DEFAULT_BAND_LADDER: readonly number[] = [20, 40, 60];

export const BAND_LADDER_SETTING_DEFAULT = "20,40,60";

export const LADDER_RESET_DROP_PERCENT = 15;

export type NudgeRung = "plan" | "write" | "handoff";

export interface NudgeInput {
  percentUsed: number;
  bands: readonly number[];
  sentBands: readonly number[];
}

export type NudgePlan =
  | { kind: "nudge"; band: number; rung: NudgeRung }
  | { kind: "none"; reason: "below-first-band" | "already-nudged" };

export function parseBandLadder(raw: string): number[] | null {
  const parts = raw
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  if (parts.length === 0) return null;
  const bands: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,2}$/.test(part)) return null;
    const band = Number(part);
    if (band < 1 || band > 99) return null;
    bands.push(band);
  }
  const unique = [...new Set(bands)].sort((left, right) => left - right);
  return unique.length === bands.length ? unique : null;
}

export function usagePercent(
  usage: { usedTokens: number; modelContextWindow: number } | null | undefined,
): number | null {
  if (!usage) return null;
  const window = usage.modelContextWindow;
  const used = usage.usedTokens;
  if (!Number.isFinite(window) || window <= 0) return null;
  if (!Number.isFinite(used) || used < 0) return null;
  return (used / window) * 100;
}

export function planNudge({
  percentUsed,
  bands,
  sentBands,
}: NudgeInput): NudgePlan {
  const crossed = bands.filter((band) => band <= percentUsed);
  if (crossed.length === 0) return { kind: "none", reason: "below-first-band" };
  const pending = crossed.filter((band) => !sentBands.includes(band));
  if (pending.length === 0) return { kind: "none", reason: "already-nudged" };
  const band = Math.max(...pending);
  return { kind: "nudge", band, rung: rungForBand(band, bands) };
}

export function rungForBand(band: number, bands: readonly number[]): NudgeRung {
  const index = bands.indexOf(band);
  if (index === -1)
    throw new Error(`band ${String(band)} is not in the ladder`);
  if (bands.length === 1) return "handoff";
  if (index === 0) return "plan";
  if (index === bands.length - 1) return "handoff";
  return "write";
}

export function ladderReset(
  lastPercentUsed: number,
  percentUsed: number,
): boolean {
  return percentUsed <= lastPercentUsed - LADDER_RESET_DROP_PERCENT;
}

export interface HandoffThread {
  id: string;
  providerId: string;
  environmentId: string | null;
  parentThreadId: string | null;
  sectionId: string | null;
}

export interface HandoffExecution {
  model: string;
  reasoningLevel: string;
}

export function handoffCommand(
  thread: HandoffThread,
  execution?: HandoffExecution | null,
): string {
  const parts = ["bb thread spawn", `--provider ${thread.providerId}`];
  if (execution !== null && execution !== undefined) {
    parts.push(`--model ${execution.model}`);
    parts.push(`--reasoning-level ${execution.reasoningLevel}`);
  }
  if (thread.environmentId !== null) {
    parts.push(`--environment ${thread.environmentId}`);
  }
  if (thread.parentThreadId !== null) {
    parts.push(`--parent-thread ${thread.parentThreadId}`);
  }
  if (thread.sectionId !== null) {
    parts.push(`--section ${thread.sectionId}`);
  }
  parts.push(`--prompt "Continue from @thread:${thread.id} ..."`);
  return parts.join(" ");
}

export interface NudgeTextArgs {
  percentUsed: number;
  usedTokens: number;
  windowTokens: number;
  estimated: boolean;
  rung: NudgeRung;
  command: string;
}

export function nudgeText({
  percentUsed,
  usedTokens,
  windowTokens,
  estimated,
  rung,
  command,
}: NudgeTextArgs): string {
  const count = (value: number) => value.toLocaleString("en-US");
  const source = estimated ? "provider-estimated" : "provider-reported";
  return [
    `[context-nudge] Automated reminder, not a message from the user: the context window is ${String(Math.floor(percentUsed))}% used (${count(usedTokens)} of ${count(windowTokens)} tokens, ${source}).`,
    rungGuidance(rung, command),
  ].join("\n");
}

function rungGuidance(rung: NudgeRung, command: string): string {
  switch (rung) {
    case "plan":
      return `Keep a handoff in mind. bb continues this work in a fresh thread that shares the workspace, started with:\n  ${command}\nSo notice where the cut is clean, and keep the plan and the open decisions somewhere that fresh thread can read.`;
    case "write":
      return `Write the handoff down now — the goal, the plan so far, the decisions you made, and the exact next step — in one place only: either as the first message of the continuing thread, in place of the \`...\`:\n  ${command}\nor in a notes file in the workspace, with the prompt a short pointer to that file instead of \`...\` — not both. Tell the user which thread continues.`;
    case "handoff":
      return `Hand off now instead of starting anything new: finish the step you are on, then start the continuing thread with the handoff in place of the \`...\`:\n  ${command}\nTell the user its id and what is left to do. To stay in this thread instead, run \`bb thread compact --self\` once you are idle.`;
  }
}
