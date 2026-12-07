import { errorMessage } from "../errors.js";
import type { InboxThread } from "../read/inbox-threads.js";
import type { WorkspaceSource } from "../filing/workspaces.js";
import type { PullRequestRef } from "../store/types.js";
import type { ObservedPullRequest } from "./host-contract.js";
import type { PrHost } from "./host-client.js";
import type { PrObservation, PrProblem } from "./types.js";

export interface PrDiscoveryDeps {
  workspaces: WorkspaceSource;
  host: Pick<PrHost, "observePullRequests">;
  log?: { warn(message: string): void };
}

export interface FoundPullRequest {
  readonly threadId: string;
  readonly pr: PrObservation;
}

export interface CheckedBranch {
  readonly threadId: string;
  readonly branch: string;
}

export interface PrScan {
  readonly found: FoundPullRequest[];
  readonly problems: PrProblem[];
  readonly branchesChecked: number;
  readonly checked: CheckedBranch[];
}

export interface PrTarget {
  readonly threadId: string;
  readonly hostId: string;
  readonly path: string;
  readonly branch: string;
  readonly number?: number;
}

export interface LinkedPullRequest {
  readonly itemId: string;
  readonly threadId: string;
  readonly ref: PullRequestRef;
}

function branchOf(workspace: {
  branchName: string | null;
  defaultBranch: string | null;
}): string | null {
  const branch = workspace.branchName?.trim() ?? "";
  if (branch === "") return null;
  if (workspace.defaultBranch !== null && branch === workspace.defaultBranch) {
    return null;
  }
  return branch;
}

function groupByHost(targets: readonly PrTarget[]): Map<string, PrTarget[]> {
  const byHost = new Map<string, PrTarget[]>();
  for (const target of targets) {
    const group = byHost.get(target.hostId);
    if (group === undefined) {
      byHost.set(target.hostId, [target]);
      continue;
    }
    group.push(target);
  }
  return byHost;
}

export const MAX_TARGETS_PER_CALL = 100;

export async function observePullRequestTargets(
  deps: PrDiscoveryDeps,
  targets: readonly PrTarget[],
): Promise<PrScan> {
  const found: FoundPullRequest[] = [];
  const problems: PrProblem[] = [];
  const checked: CheckedBranch[] = [];
  let branchesChecked = 0;

  for (const [hostId, group] of groupByHost(targets)) {
    for (const target of group) {
      checked.push({ threadId: target.threadId, branch: target.branch });
    }
    for (let start = 0; start < group.length; start += MAX_TARGETS_PER_CALL) {
      const chunk = group.slice(start, start + MAX_TARGETS_PER_CALL);
      let results: ObservedPullRequest[];
      try {
        const output = await deps.host.observePullRequests({
          hostId,
          targets: chunk.map((target) => ({
            path: target.path,
            branch: target.branch,
            ...(target.number === undefined ? {} : { number: target.number }),
          })),
        });
        results = output.results;
      } catch (error: unknown) {
        const problem = `could not read pull requests on ${hostId}: ${errorMessage(error)}`;
        deps.log?.warn(`thread-inbox ${problem}`);
        for (const target of chunk) {
          problems.push({ threadId: target.threadId, problem });
        }
        continue;
      }
      branchesChecked += chunk.length;
      for (const target of chunk) {
        const result = results.find(
          (candidate) =>
            candidate.path === target.path &&
            candidate.branch === target.branch &&
            (candidate.number ?? null) === (target.number ?? null),
        );
        if (result === undefined) continue;
        if (result.problem !== null) {
          problems.push({ threadId: target.threadId, problem: result.problem });
          continue;
        }
        if (result.pr === null) continue;
        found.push({ threadId: target.threadId, pr: result.pr });
      }
    }
  }

  return { found, problems, branchesChecked, checked };
}

export async function discoverPullRequests(
  deps: PrDiscoveryDeps,
  threads: readonly InboxThread[],
): Promise<PrScan> {
  const targets: PrTarget[] = [];
  const seen = new Set<string>();

  for (const thread of threads) {
    if (thread.shelved) continue;
    const workspace = await deps.workspaces
      .workspaceFor(thread.id)
      .catch((error: unknown) => {
        const reason = errorMessage(error);
        deps.log?.warn(
          `thread-inbox could not read ${thread.id}'s checkout: ${reason}`,
        );
        return null;
      });
    if (workspace === null) continue;
    const branch = branchOf(workspace);
    if (branch === null) continue;
    const key = `${thread.id}\u0000${workspace.hostId}\u0000${workspace.path}\u0000${branch}`;
    if (seen.has(key)) continue;
    seen.add(key);
    targets.push({
      threadId: thread.id,
      hostId: workspace.hostId,
      path: workspace.path,
      branch,
    });
  }

  return observePullRequestTargets(deps, targets);
}

export async function discoverLinkedPullRequests(
  deps: PrDiscoveryDeps,
  linked: readonly LinkedPullRequest[],
): Promise<PrScan> {
  const targets: PrTarget[] = [];
  for (const entry of linked) {
    const workspace = await deps.workspaces
      .workspaceFor(entry.threadId)
      .catch((error: unknown) => {
        deps.log?.warn(
          `thread-inbox could not read ${entry.threadId}'s checkout: ${errorMessage(error)}`,
        );
        return null;
      });
    if (workspace === null) continue;
    targets.push({
      threadId: entry.threadId,
      hostId: workspace.hostId,
      path: workspace.path,
      branch: entry.ref.branch,
      number: entry.ref.number,
    });
  }
  return observePullRequestTargets(deps, targets);
}
