import type { BbPluginApi } from "@get-bb/plugin-sdk";
import {
  type ObservePullRequestsInput,
  type ObservePullRequestsOutput,
  prHostContract,
} from "./host-contract.js";

export interface PrHost {
  observePullRequests(
    input: ObservePullRequestsInput & { readonly hostId: string },
  ): Promise<ObservePullRequestsOutput>;
}

const OBSERVE_TIMEOUT_MS = 120_000;

export function createPrHostClient(bb: Pick<BbPluginApi, "hosts">): PrHost {
  const client = bb.hosts.experimental_client({ contract: prHostContract });

  return {
    observePullRequests: ({ hostId, targets }) =>
      client.call(
        "observePullRequests",
        { targets },
        {
          hostId,
          timeoutMs: OBSERVE_TIMEOUT_MS,
        },
      ),
  };
}
