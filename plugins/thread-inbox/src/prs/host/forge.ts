import type { PullRequestForge } from "../../store/types.js";
import type {
  PrCheck,
  PrMergeState,
  PrMergeability,
  PrReview,
} from "../types.js";

const BRANCH_FORBIDDEN = /[\s~^:?*[\\\u0000-\u001f\u007f]/u;

export function safeBranchName(branch: string): string | null {
  if (branch === "" || branch.trim() !== branch) return null;
  if (branch.startsWith("-") || branch.startsWith("/")) return null;
  if (branch.endsWith("/") || branch.endsWith(".") || branch.endsWith(".lock"))
    return null;
  if (BRANCH_FORBIDDEN.test(branch)) return null;
  if (branch.includes("..") || branch.includes("@{") || branch.includes("//"))
    return null;
  return branch;
}

export function asObject(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
}

export function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

export function getString(
  object: Record<string, unknown>,
  key: string,
): string | null {
  const value = object[key];
  return typeof value === "string" && value !== "" ? value : null;
}

export function getNumber(
  object: Record<string, unknown>,
  key: string,
): number | null {
  const value = object[key];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function getBoolean(
  object: Record<string, unknown>,
  key: string,
): boolean | null {
  const value = object[key];
  return typeof value === "boolean" ? value : null;
}

export function getObject(
  object: Record<string, unknown>,
  key: string,
): Record<string, unknown> | null {
  return asObject(object[key]);
}

export type CheckKind = "passing" | "pending" | "failing";

export interface CheckTally {
  readonly total: number;
  readonly passing: number;
  readonly failing: PrCheck[];
  readonly pending: PrCheck[];
}

export function tallyChecks(
  entries: readonly { check: PrCheck; kind: CheckKind }[],
): CheckTally {
  let passing = 0;
  const failing: PrCheck[] = [];
  const pending: PrCheck[] = [];
  for (const entry of entries) {
    if (entry.kind === "passing") passing += 1;
    else if (entry.kind === "failing") failing.push(entry.check);
    else pending.push(entry.check);
  }
  return { total: entries.length, passing, failing, pending };
}

export function classifyCheckState(state: string): CheckKind {
  switch (state.trim().toUpperCase()) {
    case "SUCCESS":
    case "NEUTRAL":
    case "SKIPPED":
    case "WARNING":
      return "passing";
    case "FAILURE":
    case "ERROR":
    case "FAILED":
    case "CANCELLED":
    case "CANCELED":
    case "TIMED_OUT":
    case "TIMEOUT":
    case "ACTION_REQUIRED":
    case "STARTUP_FAILURE":
    case "STALE":
      return "failing";
    default:
      return "pending";
  }
}

export function classifyCheckStatus(status: string): CheckKind {
  switch (status.trim().toUpperCase()) {
    case "COMPLETED":
    case "SUCCESS":
      return "passing";
    default:
      return "pending";
  }
}

export function mergeabilityOf(
  mergeable: boolean | null,
  conflictingHint: boolean,
): PrMergeability {
  if (conflictingHint || mergeable === false) return "conflicting";
  if (mergeable === true) return "mergeable";
  return "unknown";
}

export function mergeStateOf(value: string | null | undefined): PrMergeState {
  switch (value?.trim().toUpperCase()) {
    case "CLEAN":
      return "clean";
    case "BLOCKED":
      return "blocked";
    case "BEHIND":
      return "behind";
    case "DIRTY":
      return "dirty";
    case "UNSTABLE":
      return "unstable";
    case "DRAFT":
      return "draft";
    case "HAS_HOOKS":
      return "has-hooks";
    case "UNKNOWN":
      return "unknown";
    case undefined:
    case "":
      return "unreported";
    default:
      return "unknown";
  }
}

export function reviewFromGithub(value: string | null): PrReview {
  switch (value?.trim().toUpperCase()) {
    case "APPROVED":
      return "approved";
    case "CHANGES_REQUESTED":
      return "changes-requested";
    case "REVIEW_REQUIRED":
      return "review-required";
    case undefined:
    case "":
      return "none";
    default:
      return "unknown";
  }
}

export function reviewFromForgejo(
  reviews: readonly { state: string; user: string }[],
): PrReview {
  const latest = new Map<string, string>();
  for (const review of reviews) latest.set(review.user, review.state);
  let approved = false;
  for (const state of latest.values()) {
    const normalized = state.trim().toUpperCase();
    if (normalized === "REQUEST_CHANGES" || normalized === "CHANGES_REQUESTED")
      return "changes-requested";
    if (normalized === "APPROVED") approved = true;
  }
  return approved ? "approved" : "none";
}

export function snippet(text: string, limit = 300): string {
  const flat = text.trim().replace(/\s+/gu, " ");
  return flat.length <= limit ? flat : `${flat.slice(0, limit)}…`;
}
