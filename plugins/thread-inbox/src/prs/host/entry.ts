import { experimental_defineHostEntry } from "@get-bb/plugin-sdk/host";
import {
  type FilingHostDeps,
  forgejoToken,
  inspectRepo,
} from "../../filing/host/entry.js";
import type { FilingRepoInspection } from "../../filing/host-contract.js";
import {
  type ObservedPullRequest,
  type ObservePullRequestsInput,
  type ObservePullRequestsOutput,
  prHostContract,
} from "../host-contract.js";
import type { PrObservation } from "../types.js";
import { safeBranchName } from "./forge.js";
import { observeForgejoPullRequests } from "./forgejo.js";
import { observeGithubPullRequests } from "./github.js";

export type PrHostDeps = FilingHostDeps;

type ForgeRepo = FilingRepoInspection & {
  forge: "forgejo" | "github";
  host: string;
  repo: string;
};

interface Group {
  readonly repo: ForgeRepo;
  readonly cwd: string;
  readonly branches: string[];
  readonly indexes: number[];
}

function problemResult(
  target: { path: string; branch: string },
  problem: string,
): ObservedPullRequest {
  return { path: target.path, branch: target.branch, pr: null, problem };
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

async function observeGroup(
  deps: PrHostDeps,
  group: Group,
): Promise<Map<string, PrObservation>> {
  if (group.repo.forge === "github") {
    return observeGithubPullRequests(
      { run: deps.run },
      group.repo,
      group.cwd,
      group.branches,
    );
  }
  return observeForgejoPullRequests(
    {
      fetch: deps.fetch,
      token: (host) => forgejoToken(deps, host),
    },
    group.repo,
    group.branches,
  );
}

export function prHostHandlers(deps: PrHostDeps) {
  return {
    async observePullRequests(
      input: ObservePullRequestsInput,
    ): Promise<ObservePullRequestsOutput> {
      const results: (ObservedPullRequest | undefined)[] = input.targets.map(
        () => undefined,
      );
      const groups = new Map<string, Group>();
      for (const [index, target] of input.targets.entries()) {
        const branch = safeBranchName(target.branch);
        if (branch === null) {
          results[index] = problemResult(
            target,
            `refusing to read a pull request for an unusable branch name (${target.branch})`,
          );
          continue;
        }
        const repo = await inspectRepo(deps, target.path);
        if (repo === null) {
          results[index] = problemResult(
            target,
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
        const existing = groups.get(key);
        if (existing === undefined) {
          groups.set(key, {
            repo: forgeRepo,
            cwd: repo.root,
            branches: [branch],
            indexes: [index],
          });
          continue;
        }
        existing.branches.push(branch);
        existing.indexes.push(index);
      }

      for (const group of groups.values()) {
        try {
          const found = await observeGroup(deps, group);
          for (const [position, index] of group.indexes.entries()) {
            const target = input.targets[index];
            const branch = group.branches[position];
            if (target === undefined || branch === undefined) continue;
            results[index] = {
              path: target.path,
              branch,
              pr: found.get(branch) ?? null,
              problem: null,
            };
          }
        } catch (error: unknown) {
          const message =
            error instanceof Error ? error.message : String(error);
          for (const index of group.indexes) {
            const target = input.targets[index];
            if (target === undefined) continue;
            results[index] = problemResult(target, message);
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
