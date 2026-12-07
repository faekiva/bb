import { FORGE_LABELS } from "../filing/types.js";
import {
  PR_ACTION_LABELS,
  type PrAction,
  type PrObservation,
} from "./types.js";

export type PrRef = Pick<
  PrObservation,
  | "forge"
  | "host"
  | "repo"
  | "number"
  | "url"
  | "title"
  | "branch"
  | "baseBranch"
>;

export interface PrBriefInput {
  readonly pr: PrRef;
  readonly action: PrAction;
  readonly threadId: string;
  readonly threadTitle: string | null;
  readonly state: string;
  readonly workspacePath: string | null;
}

const ACTION_INSTRUCTIONS = {
  "fix-check":
    "Make every failing check pass: fix the cause on the pull request's branch, run the same checks locally, then push. Do not merge the pull request.",
  "resolve-conflicts":
    "Bring the base branch into the pull request's branch, resolve every conflict, re-run the checks the pull request runs, then push. Do not merge the pull request.",
  land: "Wait for the checks to pass, fix a failing check or resolve a conflict if one appears, then merge the pull request once it is clean. Report the merge commit, or what still blocks it.",
} as const satisfies Record<PrAction, string>;

function subject(pr: PrRef): string {
  return `pull request #${String(pr.number)} on ${FORGE_LABELS[pr.forge]} (${pr.host}/${pr.repo})`;
}

export function prBrief(input: PrBriefInput): string {
  const { pr, action, threadId, threadTitle, state, workspacePath } = input;
  const thread =
    threadTitle === null ? threadId : `${threadTitle} (${threadId})`;
  const lines = [
    `${PR_ACTION_LABELS[action]} ${subject(pr)}: "${pr.title}".`,
    "",
    `- URL: ${pr.url}`,
    `- Branch: ${pr.branch} into ${pr.baseBranch}`,
    `- State: ${state.replace(/\.$/u, "")}.`,
    `- From thread: ${thread}`,
  ];
  if (workspacePath !== null) {
    lines.push(`- Checkout: ${workspacePath}`);
  }
  lines.push(
    "",
    ACTION_INSTRUCTIONS[action],
    "",
    "Only merge once every check is green and the branch has no conflicts with its base.",
  );
  return lines.join("\n");
}

export function startedReason(
  action: PrAction,
  pr: PrRef,
  childThreadId: string,
): string {
  return `Started child thread ${childThreadId} to ${PR_ACTION_LABELS[action].toLowerCase()} ${subject(pr)}`;
}
