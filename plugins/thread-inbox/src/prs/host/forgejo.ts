import {
  type CheckTally,
  type CheckKind,
  asArray,
  asObject,
  classifyCheckState,
  getBoolean,
  getNumber,
  getObject,
  getString,
  mergeabilityOf,
  reviewFromForgejo,
  snippet,
  tallyChecks,
} from "./forge.js";
import type { PrCheck } from "../types.js";
import { type PrObservation, prObservationSchema } from "../types.js";

export interface ForgejoRepo {
  readonly host: string;
  readonly repo: string;
}

export interface ForgejoDeps {
  readonly fetch: typeof fetch;
  readonly token: (host: string) => Promise<string>;
}

const MAX_PULL_REQUESTS = 50;
const DETAIL_CHARS = 300;

async function getJson(
  deps: ForgejoDeps,
  url: string,
  token: string,
  what: string,
): Promise<unknown> {
  const response = await deps
    .fetch(url, {
      headers: {
        authorization: `token ${token}`,
        accept: "application/json",
      },
    })
    .catch((error: unknown) => {
      throw new Error(
        `Forgejo could not answer for ${what}: ${error instanceof Error ? error.message : String(error)}`,
      );
    });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(
      `Forgejo refused ${what} (HTTP ${String(response.status)}): ${snippet(text, DETAIL_CHARS)}`,
    );
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new Error(
      `Forgejo answered ${what} with something that is not JSON: ${snippet(text, DETAIL_CHARS)}`,
    );
  }
}

function pullNumber(pull: Record<string, unknown>): number | null {
  return getNumber(pull, "number");
}

function headBranch(pull: Record<string, unknown>): string | null {
  return getString(getObject(pull, "head") ?? {}, "ref");
}

function isOpen(pull: Record<string, unknown>): boolean {
  return getString(pull, "state") === "open";
}

function pickForBranch(
  pulls: readonly Record<string, unknown>[],
  branch: string,
): Record<string, unknown> | undefined {
  const matching = pulls.filter((pull) => headBranch(pull) === branch);
  return matching.find(isOpen) ?? matching[0];
}

function checkFromStatus(entry: Record<string, unknown>): PrCheck {
  return {
    name: getString(entry, "context") ?? "check",
    url: getString(entry, "target_url"),
    summary: getString(entry, "description"),
  };
}

async function checksFor(
  deps: ForgejoDeps,
  base: string,
  token: string,
  sha: string | null,
): Promise<CheckTally> {
  if (sha === null) return { total: 0, passing: 0, failing: [], pending: [] };
  const combined = asObject(
    await getJson(
      deps,
      `${base}/commits/${sha}/status`,
      token,
      "a pull request's checks",
    ),
  );
  if (combined === null)
    return { total: 0, passing: 0, failing: [], pending: [] };
  const seen = new Set<string>();
  const entries: { check: PrCheck; kind: CheckKind }[] = [];
  for (const raw of asArray(combined.statuses)) {
    const status = asObject(raw);
    if (status === null) continue;
    const check = checkFromStatus(status);
    if (seen.has(check.name)) continue;
    seen.add(check.name);
    entries.push({
      check,
      kind: classifyCheckState(getString(status, "status") ?? ""),
    });
  }
  if (entries.length === 0) {
    const state = classifyCheckState(getString(combined, "state") ?? "");
    if (state !== "passing") {
      entries.push({
        check: { name: "checks", url: null, summary: null },
        kind: state,
      });
    }
  }
  return tallyChecks(entries);
}

async function reviewFor(
  deps: ForgejoDeps,
  base: string,
  token: string,
  number: number,
): Promise<PrObservation["review"]> {
  const raw = await getJson(
    deps,
    `${base}/pulls/${String(number)}/reviews`,
    token,
    "a pull request's reviews",
  ).catch(() => undefined);
  if (raw === undefined) return "unknown";
  const reviews: { state: string; user: string }[] = [];
  for (const entry of asArray(raw)) {
    const review = asObject(entry);
    if (review === null) continue;
    const state = getString(review, "state");
    if (state === null) continue;
    const user = getObject(review, "user") ?? {};
    reviews.push({ state, user: getString(user, "login") ?? "someone" });
  }
  return reviewFromForgejo(reviews);
}

async function observationFor(
  deps: ForgejoDeps,
  base: string,
  token: string,
  repo: ForgejoRepo,
  pull: Record<string, unknown>,
  branch: string | null,
): Promise<PrObservation> {
  const number = pullNumber(pull);
  const url = getString(pull, "html_url");
  const head = getObject(pull, "head") ?? {};
  const branchRef = getString(head, "ref") ?? branch;
  const baseRef = getString(getObject(pull, "base") ?? {}, "ref");
  if (
    number === null ||
    url === null ||
    branchRef === null ||
    baseRef === null
  ) {
    throw new Error(
      `Forgejo described pull request ${String(number ?? "?")} without the number, URL, head branch or base branch`,
    );
  }
  const merged = getBoolean(pull, "merged") === true;
  const state = merged ? "merged" : isOpen(pull) ? "open" : ("closed" as const);
  const open = state === "open";
  return prObservationSchema.parse({
    forge: "forgejo" as const,
    host: repo.host,
    repo: repo.repo,
    number,
    url,
    title: getString(pull, "title") ?? `#${String(number)}`,
    state,
    draft: getBoolean(pull, "draft") === true,
    branch: branchRef,
    baseBranch: baseRef,
    mergeability: mergeabilityOf(
      getBoolean(pull, "mergeable"),
      getBoolean(pull, "has_conflicts") === true,
    ),
    mergeState: "unreported",
    checks: open
      ? await checksFor(deps, base, token, getString(head, "sha"))
      : { total: 0, passing: 0, failing: [], pending: [] },
    review: open ? await reviewFor(deps, base, token, number) : "none",
  });
}

async function pullByNumber(
  deps: ForgejoDeps,
  base: string,
  token: string,
  number: number,
): Promise<Record<string, unknown> | null> {
  try {
    const raw = await getJson(
      deps,
      `${base}/pulls/${String(number)}`,
      token,
      "a pull request",
    );
    return asObject(raw);
  } catch (error: unknown) {
    if (error instanceof Error && /HTTP 404/u.test(error.message)) return null;
    throw error;
  }
}

export async function observeForgejoPullRequestByNumber(
  deps: ForgejoDeps,
  repo: ForgejoRepo,
  number: number,
): Promise<PrObservation | null> {
  const base = `https://${repo.host}/api/v1/repos/${repo.repo}`;
  const token = await deps.token(repo.host);
  const pull = await pullByNumber(deps, base, token, number);
  if (pull === null) return null;
  return observationFor(deps, base, token, repo, pull, null);
}

export async function observeForgejoPullRequests(
  deps: ForgejoDeps,
  repo: ForgejoRepo,
  branches: readonly string[],
): Promise<Map<string, PrObservation>> {
  const base = `https://${repo.host}/api/v1/repos/${repo.repo}`;
  const token = await deps.token(repo.host);
  const listed = asArray(
    await getJson(
      deps,
      `${base}/pulls?state=all&sort=recentupdate&limit=${String(MAX_PULL_REQUESTS)}`,
      token,
      "the pull request list",
    ),
  );
  const pulls = listed
    .map(asObject)
    .filter((pull): pull is Record<string, unknown> => pull !== null);
  const found = new Map<string, PrObservation>();
  for (const branch of branches) {
    const pull = pickForBranch(pulls, branch);
    if (pull === undefined) continue;
    found.set(
      branch,
      await observationFor(deps, base, token, repo, pull, branch),
    );
  }
  return found;
}
