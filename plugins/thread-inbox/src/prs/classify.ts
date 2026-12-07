import {
  PR_ACTION_LABELS,
  type PrActionAvailability,
  type PrCheck,
  type PrObservation,
  type PrPhase,
} from "./types.js";

export interface PrClassification {
  phase: PrPhase;
  reasons: readonly string[];
  detail: string;
}

const MAX_NAMED_CHECKS = 3;

function checkNames(checks: readonly PrCheck[]): string {
  const names = checks.slice(0, MAX_NAMED_CHECKS).map((check) => check.name);
  const rest = checks.length - names.length;
  if (rest <= 0) return names.join(", ");
  return `${names.join(", ")} and ${String(rest)} more`;
}

function failingReason(pr: PrObservation): string {
  const count = pr.checks.failing.length;
  return `${String(count)} ${count === 1 ? "check is" : "checks are"} failing (${checkNames(pr.checks.failing)})`;
}

function pendingReason(pr: PrObservation): string {
  const count = pr.checks.pending.length;
  return `waiting on ${String(count)} ${count === 1 ? "check" : "checks"} (${checkNames(pr.checks.pending)})`;
}

function passedReason(pr: PrObservation): string | null {
  const count = pr.checks.passing;
  if (count === 0) return null;
  return `${String(count)} ${count === 1 ? "check" : "checks"} passed`;
}

export function classifyPullRequest(pr: PrObservation): PrClassification {
  if (pr.state !== "open") {
    return {
      phase: "waiting",
      reasons: [
        pr.state === "merged"
          ? "it is already merged"
          : "it was closed without merging",
      ],
      detail: `This pull request is ${pr.state}.`,
    };
  }

  const blocked: string[] = [];
  const ready: string[] = [];
  const waiting: string[] = [];

  if (pr.mergeability === "conflicting") {
    blocked.push(`conflicts with ${pr.baseBranch}`);
  } else if (pr.mergeability === "unknown") {
    waiting.push(
      `the forge has not worked out yet whether it merges cleanly into ${pr.baseBranch}`,
    );
  } else {
    ready.push(`no conflicts with ${pr.baseBranch}`);
  }

  if (pr.checks.failing.length > 0) {
    blocked.push(failingReason(pr));
  }
  if (pr.checks.pending.length > 0) {
    waiting.push(pendingReason(pr));
  }
  const passed = passedReason(pr);
  if (passed !== null) ready.push(passed);

  switch (pr.review) {
    case "changes-requested":
      blocked.push("a reviewer asked for changes");
      break;
    case "review-required":
      waiting.push("waiting on a required review");
      break;
    case "approved":
      ready.push("a reviewer approved it");
      break;
    case "unknown":
      waiting.push("the forge did not report its review state");
      break;
    case "none":
      break;
  }

  if (pr.draft) waiting.push("it is still a draft");

  switch (pr.mergeState) {
    case "blocked":
      blocked.push(
        "the forge is still blocking the merge (a required review or check has not passed)",
      );
      break;
    case "behind":
      waiting.push(
        `its base branch ${pr.baseBranch} has moved ahead; the branch needs updating`,
      );
      break;
    case "dirty":
      if (pr.mergeability !== "conflicting") {
        blocked.push(`conflicts with ${pr.baseBranch}`);
      }
      break;
    case "unstable":
      if (pr.checks.pending.length === 0) {
        waiting.push("the forge says a check has not settled");
      }
      break;
    case "has-hooks":
      waiting.push("the forge is still running its pre-receive hooks");
      break;
    case "unknown":
      waiting.push("the forge has not reported a usable merge state");
      break;
    case "clean":
    case "draft":
    case "unreported":
      break;
  }

  const reasons =
    blocked.length > 0 ? blocked : waiting.length > 0 ? waiting : ready;
  const phase: PrPhase =
    blocked.length > 0 ? "blocked" : waiting.length > 0 ? "waiting" : "ready";
  return {
    phase,
    reasons,
    detail: `${capitalize(phase)}: ${reasons.join("; ")}.`,
  };
}

export function actionsFor(pr: PrObservation): PrActionAvailability[] {
  const failing = pr.checks.failing.length > 0;
  return [
    {
      action: "fix-check",
      label: PR_ACTION_LABELS["fix-check"],
      enabled: failing,
      hint: failing
        ? `Fixes ${checkNames(pr.checks.failing)} on branch ${pr.branch}`
        : "No check is failing",
    },
    {
      action: "resolve-conflicts",
      label: PR_ACTION_LABELS["resolve-conflicts"],
      enabled: pr.mergeability === "conflicting",
      hint:
        pr.mergeability === "conflicting"
          ? `Merges ${pr.baseBranch} into ${pr.branch} and resolves what conflicts`
          : `No conflicts with ${pr.baseBranch}`,
    },
    {
      action: "land",
      label: PR_ACTION_LABELS.land,
      enabled: pr.state === "open" && !pr.draft,
      hint:
        pr.state !== "open"
          ? "Only an open pull request can be landed"
          : pr.draft
            ? "It has to be marked ready for review first"
            : "Waits for the checks, fixes conflicts, then merges it",
    },
  ];
}

function capitalize(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}
