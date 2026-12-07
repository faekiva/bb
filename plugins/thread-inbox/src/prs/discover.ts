import { errorMessage } from "../errors.js";
import type { InboxThread } from "../read/inbox-threads.js";
import type { WorkspaceSource } from "../filing/workspaces.js";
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

export interface PrScan {
  readonly found: FoundPullRequest[];
  readonly problems: PrProblem[];
  readonly branchesChecked: number;
}

interface Target {
  readonly threadId: string;
  readonly path: string;
  readonly branch: string;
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

export async function discoverPullRequests(
  deps: PrDiscoveryDeps,
  threads: readonly InboxThread[],
): Promise<PrScan> {
  const byHost = new Map<string, Target[]>();
  const problems: PrProblem[] = [];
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
    const targets = byHost.get(workspace.hostId);
    const target: Target = {
      threadId: thread.id,
      path: workspace.path,
      branch,
    };
    if (targets === undefined) {
      byHost.set(workspace.hostId, [target]);
      continue;
    }
    targets.push(target);
  }

  const found: FoundPullRequest[] = [];
  let branchesChecked = 0;

  for (const [hostId, targets] of byHost) {
    let results: ObservedPullRequest[];
    try {
      const output = await deps.host.observePullRequests({
        hostId,
        targets: targets.map((target) => ({
          path: target.path,
          branch: target.branch,
        })),
      });
      results = output.results;
    } catch (error: unknown) {
      const problem = `could not read pull requests on ${hostId}: ${errorMessage(error)}`;
      deps.log?.warn(`thread-inbox ${problem}`);
      for (const target of targets) {
        problems.push({ threadId: target.threadId, problem });
      }
      continue;
    }
    branchesChecked += targets.length;
    for (const target of targets) {
      const result = results.find(
        (candidate) =>
          candidate.path === target.path && candidate.branch === target.branch,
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

  return { found, problems, branchesChecked };
}
