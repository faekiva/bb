import type { CommandRunner } from "../../filing/host/entry.js";
import {
  type CheckKind,
  type CheckTally,
  asArray,
  asObject,
  classifyCheckState,
  classifyCheckStatus,
  getBoolean,
  getNumber,
  getString,
  mergeStateOf,
  mergeabilityOf,
  reviewFromGithub,
  snippet,
  tallyChecks,
} from "./forge.js";
import {
  type PrCheck,
  type PrObservation,
  prObservationSchema,
} from "../types.js";

export interface GithubRepo {
  readonly host: string;
  readonly repo: string;
}

export interface GithubDeps {
  readonly run: CommandRunner;
}

const MAX_DETAIL_CHARS = 300;
const GH_TIMEOUT_NOTE = "GitHub CLI";
const GH_JSON_FIELDS =
  "number,title,state,url,isDraft,headRefName,baseRefName,mergeable,mergeStateStatus,reviewDecision,statusCheckRollup";

function repoFlag(repo: GithubRepo): string {
  return repo.host === "github.com" ? repo.repo : `${repo.host}/${repo.repo}`;
}

function checkFromRollup(entry: Record<string, unknown>): PrCheck {
  return {
    name: getString(entry, "name") ?? getString(entry, "context") ?? "check",
    url: getString(entry, "detailsUrl") ?? getString(entry, "targetUrl"),
    summary: getString(entry, "description"),
  };
}

function rollupKind(entry: Record<string, unknown>): CheckKind {
  const status = getString(entry, "status");
  if (status !== null) {
    const conclusion = getString(entry, "conclusion");
    return conclusion === null
      ? classifyCheckStatus(status)
      : classifyCheckState(conclusion);
  }
  return classifyCheckState(getString(entry, "state") ?? "");
}

function checksFromRollup(rollup: unknown): CheckTally {
  const entries: { check: PrCheck; kind: CheckKind }[] = [];
  for (const raw of asArray(rollup)) {
    const entry = asObject(raw);
    if (entry === null) continue;
    entries.push({ check: checkFromRollup(entry), kind: rollupKind(entry) });
  }
  return tallyChecks(entries);
}

function observationFor(
  repo: GithubRepo,
  raw: unknown,
  branch: string | null,
): PrObservation {
  const subject =
    branch === null ? "a pull request" : `the pull request for ${branch}`;
  const pull = asObject(raw);
  if (pull === null) {
    throw new Error(`GitHub described ${subject} as not an object`);
  }
  const number = getNumber(pull, "number");
  const url = getString(pull, "url");
  const stateRaw = getString(pull, "state")?.toUpperCase();
  const baseBranch = getString(pull, "baseRefName");
  const headBranch = getString(pull, "headRefName") ?? branch;
  if (
    number === null ||
    url === null ||
    headBranch === null ||
    baseBranch === null
  ) {
    throw new Error(
      `GitHub described ${subject} without the number, URL, head branch or base branch`,
    );
  }
  if (branch !== null && headBranch !== branch) {
    throw new Error(
      `GitHub answered about ${headBranch} when ${branch} was asked for`,
    );
  }
  const mergeableRaw = getString(pull, "mergeable")?.toUpperCase();
  const mergeState = getString(pull, "mergeStateStatus")?.toUpperCase();
  return prObservationSchema.parse({
    forge: "github" as const,
    host: repo.host,
    repo: repo.repo,
    number,
    url,
    title: getString(pull, "title") ?? `#${String(number)}`,
    state:
      stateRaw === "MERGED"
        ? "merged"
        : stateRaw === "OPEN"
          ? "open"
          : "closed",
    draft: getBoolean(pull, "isDraft") === true,
    branch: headBranch,
    baseBranch,
    mergeability: mergeabilityOf(
      mergeableRaw === "MERGEABLE"
        ? true
        : mergeableRaw === "CONFLICTING"
          ? false
          : null,
      mergeState === "DIRTY",
    ),
    mergeState: mergeStateOf(mergeState),
    checks: checksFromRollup(pull.statusCheckRollup),
    review: reviewFromGithub(getString(pull, "reviewDecision")),
  });
}

function pick(
  pulls: readonly unknown[],
  branch: string,
): Record<string, unknown> | undefined {
  const objects = pulls
    .map(asObject)
    .filter((pull): pull is Record<string, unknown> => pull !== null)
    .filter(
      (pull) =>
        getString(pull, "headRefName") === branch ||
        getString(pull, "headRefName") === null,
    );
  return (
    objects.find(
      (pull) => getString(pull, "state")?.toUpperCase() === "OPEN",
    ) ?? objects[0]
  );
}

function parseList(stdout: string, branch: string): unknown[] {
  const text = stdout.trim();
  if (text === "") return [];
  try {
    const parsed: unknown = JSON.parse(text);
    if (!Array.isArray(parsed)) {
      throw new Error(
        `GitHub answered the pull request list for ${branch} with something that is not a list`,
      );
    }
    return parsed;
  } catch (error: unknown) {
    if (error instanceof Error && error.message.startsWith("GitHub answered")) {
      throw error;
    }
    throw new Error(
      `GitHub answered the pull request list for ${branch} with something that is not JSON: ${snippet(stdout, MAX_DETAIL_CHARS)}`,
    );
  }
}

export async function observeGithubPullRequestByNumber(
  deps: GithubDeps,
  repo: GithubRepo,
  cwd: string,
  number: number,
): Promise<PrObservation | null> {
  const result = await deps.run(
    [
      "gh",
      "pr",
      "view",
      String(number),
      "--repo",
      repoFlag(repo),
      "--json",
      GH_JSON_FIELDS,
    ],
    { cwd },
  );
  if (result.code !== 0) {
    if (
      /could not resolve to a pullrequest|no pull requests? found/iu.test(
        result.stderr,
      )
    ) {
      return null;
    }
    throw new Error(
      `${GH_TIMEOUT_NOTE} could not read pull request #${String(number)}: ${snippet(result.stderr.trim() || result.stdout, MAX_DETAIL_CHARS)}`,
    );
  }
  const text = result.stdout.trim();
  if (text === "") return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    throw new Error(
      `GitHub answered with something that is not JSON for #${String(number)}: ${snippet(result.stdout, MAX_DETAIL_CHARS)}`,
    );
  }
  if (asObject(parsed) === null) return null;
  return observationFor(repo, parsed, null);
}

export async function observeGithubPullRequests(
  deps: GithubDeps,
  repo: GithubRepo,
  cwd: string,
  branches: readonly string[],
): Promise<Map<string, PrObservation>> {
  const found = new Map<string, PrObservation>();
  for (const branch of branches) {
    const result = await deps.run(
      [
        "gh",
        "pr",
        "list",
        "--repo",
        repoFlag(repo),
        "--head",
        branch,
        "--state",
        "all",
        "--limit",
        "20",
        "--json",
        GH_JSON_FIELDS,
      ],
      { cwd },
    );
    if (result.code !== 0) {
      if (/no pull requests? (?:match|found)/iu.test(result.stderr)) continue;
      throw new Error(
        `${GH_TIMEOUT_NOTE} could not list the pull requests for ${branch}: ${snippet(result.stderr.trim() || result.stdout, MAX_DETAIL_CHARS)}`,
      );
    }
    const pull = pick(parseList(result.stdout, branch), branch);
    if (pull === undefined) continue;
    found.set(branch, observationFor(repo, pull, branch));
  }
  return found;
}
