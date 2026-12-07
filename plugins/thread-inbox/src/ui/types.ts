import type { StandardSchemaV1InferOutput } from "@get-bb/plugin-sdk/app";
import type { inboxRpcContract } from "../rpc.js";

export type ItemsListResult = StandardSchemaV1InferOutput<
  (typeof inboxRpcContract)["items_list"]["output"]
>;
export type InboxItem = ItemsListResult["items"][number];

export type PendingAnswersResult = StandardSchemaV1InferOutput<
  (typeof inboxRpcContract)["answers_pending"]["output"]
>;
export type PendingAnswer = PendingAnswersResult["answers"][number];

export type SuggestedAnswer = InboxItem["answers"][number];
export type AnswerRoute = SuggestedAnswer["route"];

export type ThreadsListResult = StandardSchemaV1InferOutput<
  (typeof inboxRpcContract)["threads_list"]["output"]
>;
export type InboxThread = ThreadsListResult["threads"][number];

export type ChangelogListResult = StandardSchemaV1InferOutput<
  (typeof inboxRpcContract)["changelog_list"]["output"]
>;
export type InboxEvent = ChangelogListResult["events"][number];

export type ItemKind = InboxItem["kind"];
export type VerificationState = InboxItem["verification"];
