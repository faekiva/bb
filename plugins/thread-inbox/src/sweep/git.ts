import type { BbPluginApi } from "@get-bb/plugin-sdk";
import {
  type LandedSince,
  type LandedSinceInput,
  sweepHostContract,
  type WorkspaceState,
  type WorkspaceStateInput,
} from "./host-contract.js";

export interface GitFacts {
  workspace(
    input: WorkspaceStateInput & { readonly hostId: string },
  ): Promise<WorkspaceState>;
  landedSince(
    input: LandedSinceInput & { readonly hostId: string },
  ): Promise<LandedSince>;
}

const GIT_TIMEOUT_MS = 60_000;

export function createGitHostClient(bb: Pick<BbPluginApi, "hosts">): GitFacts {
  const client = bb.hosts.experimental_client({
    contract: sweepHostContract,
  });

  return {
    workspace: ({ hostId, path }) =>
      client.call("workspaceState", { path }, {
        hostId,
        timeoutMs: GIT_TIMEOUT_MS,
      }),
    landedSince: ({ hostId, path, since, probePaths }) =>
      client.call("landedSince", { path, since, probePaths }, {
        hostId,
        timeoutMs: GIT_TIMEOUT_MS,
      }),
  };
}
