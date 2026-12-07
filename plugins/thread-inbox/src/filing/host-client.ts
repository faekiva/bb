import type { BbPluginApi } from "@get-bb/plugin-sdk";
import {
  type CreateIssueInput,
  type CreatePlanTaskInput,
  type CreateStoreTaskInput,
  filingHostContract,
  type FiledIssueOutput,
  type FiledTaskOutput,
  type InspectInput,
  type InspectOutput,
} from "./host-contract.js";

export interface FilingHost {
  inspect(
    input: InspectInput & { readonly hostId: string },
  ): Promise<InspectOutput>;
  createPlanTask(
    input: CreatePlanTaskInput & { readonly hostId: string },
  ): Promise<FiledTaskOutput>;
  createStoreTask(
    input: CreateStoreTaskInput & { readonly hostId: string },
  ): Promise<FiledTaskOutput>;
  createIssue(
    input: CreateIssueInput & { readonly hostId: string },
  ): Promise<FiledIssueOutput>;
}

const INSPECT_TIMEOUT_MS = 90_000;
const FILE_TIMEOUT_MS = 120_000;

export function createFilingHostClient(
  bb: Pick<BbPluginApi, "hosts">,
): FilingHost {
  const client = bb.hosts.experimental_client({
    contract: filingHostContract,
  });

  const inspect: FilingHost["inspect"] = ({ hostId, path, substrateDir }) =>
    client.call("inspect", { path, substrateDir }, {
      hostId,
      timeoutMs: INSPECT_TIMEOUT_MS,
    });

  const createPlanTask: FilingHost["createPlanTask"] = ({
    hostId,
    ...input
  }) =>
    client.call("createPlanTask", input, {
      hostId,
      timeoutMs: FILE_TIMEOUT_MS,
    });

  const createStoreTask: FilingHost["createStoreTask"] = ({
    hostId,
    ...input
  }) =>
    client.call("createStoreTask", input, {
      hostId,
      timeoutMs: FILE_TIMEOUT_MS,
    });

  const createIssue: FilingHost["createIssue"] = ({ hostId, ...input }) =>
    client.call("createIssue", input, {
      hostId,
      timeoutMs: FILE_TIMEOUT_MS,
    });

  return { inspect, createPlanTask, createStoreTask, createIssue };
}
