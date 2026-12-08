import { experimental_defineHostEntry } from "@get-bb/plugin-sdk/host";
import { errorMessage } from "../../errors.js";
import {
  checkedRunner,
  type FilingHostDeps,
  forgejoToken,
  inspectRepo,
  type RepoReading,
} from "../../filing/host/entry.js";
import type { FilingRepoInspection } from "../../filing/host-contract.js";
import {
  type ObservedPullRequest,
  type ObservePullRequestsInput,
  type ObservePullRequestsOutput,
  prHostContract,
  type PrTarget,
} from "../host-contract.js";
import type { PrObservation } from "../types.js";
import { safeBranchName } from "./forge.js";
import {
  observeForgejoPullRequestByNumber,
  observeForgejoPullRequests,
} from "./forgejo.js";
import {
  observeGithubPullRequestByNumber,
  observeGithubPullRequests,
} from "./github.js";

export type PrHostDeps = FilingHostDeps;

type ForgeRepo = FilingRepoInspection & {
  forge: "forgejo" | "github";
  host: string;
  repo: string;
};

interface GroupEntry {
  readonly target: PrTarget;
  readonly index: number;
}

interface Group {
  readonly repo: ForgeRepo;
  readonly cwd: string;
  readonly entries: readonly GroupEntry[];
}

interface GroupMeta {
  readonly repo: ForgeRepo;
  readonly cwd: string;
}

interface Positioned {
  readonly target: PrTarget;
  readonly position: number;
}

function problemResult(target: PrTarget, problem: string): ObservedPullRequest {
  return {
    path: target.path,
    branch: target.branch,
    number: target.number ?? null,
    pr: null,
    problem,
  };
}

function groupKey(repo: ForgeRepo): string {
  return `${repo.forge}\u0000${repo.host}\u0000${repo.repo}`;
}

function repoProblem(repo: FilingRepoInspection): string | null {
  if (repo.problem !== null) return repo.problem;
  if (repo.forge === null || repo.host === null || repo.repo === null) {
    return "the thread's checkout has no forge remote to read a pull request from";
  }
  return null;
}

interface GroupOutcome {
  readonly observations: (PrObservation | null)[];
  readonly problems: (string | null)[];
}

async function observeGroup(
  deps: PrHostDeps,
  group: Group,
): Promise<GroupOutcome> {
  const observations: (PrObservation | null)[] = group.entries.map(() => null);
  const problems: (string | null)[] = group.entries.map(() => null);
  const byBranch: Positioned[] = [];
  const byNumber: Positioned[] = [];
  group.entries.forEach((entry, position) => {
    const positioned = { target: entry.target, position };
    if (entry.target.number === undefined) byBranch.push(positioned);
    else byNumber.push(positioned);
  });

  const forgejoDeps = {
    fetch: deps.fetch,
    token: (host: string) => forgejoToken(deps, host),
  };
  const githubDeps = { run: checkedRunner(deps) };

  if (byBranch.length > 0) {
    const branches = [...new Set(byBranch.map((entry) => entry.target.branch))];
    const found =
      group.repo.forge === "github"
        ? await observeGithubPullRequests(
            githubDeps,
            group.repo,
            group.cwd,
            branches,
          )
        : await observeForgejoPullRequests(forgejoDeps, group.repo, branches);
    for (const entry of byBranch) {
      observations[entry.position] = found.get(entry.target.branch) ?? null;
    }
  }

  for (const entry of byNumber) {
    const number = entry.target.number;
    if (number === undefined) continue;
    try {
      observations[entry.position] =
        group.repo.forge === "github"
          ? await observeGithubPullRequestByNumber(
              githubDeps,
              group.repo,
              group.cwd,
              number,
            )
          : await observeForgejoPullRequestByNumber(
              forgejoDeps,
              group.repo,
              number,
            );
    } catch (error: unknown) {
      problems[entry.position] = errorMessage(error);
    }
  }

  return { observations, problems };
}

export function prHostHandlers(deps: PrHostDeps) {
  return {
    async observePullRequests(
      input: ObservePullRequestsInput,
    ): Promise<ObservePullRequestsOutput> {
      const results: (ObservedPullRequest | undefined)[] = input.targets.map(
        () => undefined,
      );
      const metas = new Map<string, GroupMeta>();
      const grouped = new Map<string, GroupEntry[]>();
      for (const [index, target] of input.targets.entries()) {
        const branch = safeBranchName(target.branch);
        if (branch === null) {
          results[index] = problemResult(
            target,
            `refusing to read a pull request for an unusable branch name (${target.branch})`,
          );
          continue;
        }
        let reading: RepoReading;
        try {
          reading = await inspectRepo(deps, target.path);
        } catch (error: unknown) {
          results[index] = problemResult(
            target,
            `could not read the thread's checkout at ${target.path}: ${errorMessage(error)}`,
          );
          continue;
        }
        const repo = reading.repo;
        if (repo === null) {
          results[index] = problemResult(
            target,
            reading.reason ??
              `the thread's checkout at ${target.path} is not a git repository`,
          );
          continue;
        }
        const problem = repoProblem(repo);
        if (
          problem !== null ||
          repo.forge === null ||
          repo.host === null ||
          repo.repo === null
        ) {
          results[index] = problemResult(
            target,
            problem ?? "the thread's checkout has no forge remote",
          );
          continue;
        }
        const forgeRepo: ForgeRepo = {
          ...repo,
          forge: repo.forge,
          host: repo.host,
          repo: repo.repo,
        };
        const key = groupKey(forgeRepo);
        const entry: GroupEntry = { target: { ...target, branch }, index };
        const existing = grouped.get(key);
        if (existing === undefined) {
          metas.set(key, { repo: forgeRepo, cwd: repo.root });
          grouped.set(key, [entry]);
          continue;
        }
        existing.push(entry);
      }

      for (const [key, entries] of grouped) {
        const meta = metas.get(key);
        if (meta === undefined) continue;
        const withEntries: Group = { ...meta, entries };
        try {
          const outcome = await observeGroup(deps, withEntries);
          for (const [position, entry] of entries.entries()) {
            const problem = outcome.problems[position] ?? null;
            results[entry.index] =
              problem === null
                ? {
                    path: entry.target.path,
                    branch: entry.target.branch,
                    number: entry.target.number ?? null,
                    pr: outcome.observations[position] ?? null,
                    problem: null,
                  }
                : problemResult(entry.target, problem);
          }
        } catch (error: unknown) {
          const message =
            error instanceof Error ? error.message : String(error);
          for (const entry of entries) {
            results[entry.index] = problemResult(entry.target, message);
          }
        }
      }

      return {
        results: results.flatMap((result) =>
          result === undefined ? [] : [result],
        ),
      };
    },
  };
}

export function prHostEntry(deps: PrHostDeps) {
  return experimental_defineHostEntry({
    contract: prHostContract,
    handlers: prHostHandlers(deps),
  });
}
