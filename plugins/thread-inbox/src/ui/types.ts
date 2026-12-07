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

export type FindDestinationsResult = StandardSchemaV1InferOutput<
  (typeof inboxRpcContract)["find_destinations"]["output"]
>;
export type FindDestinationEntry = FindDestinationsResult["destinations"][number];
export type FindDestination = FindDestinationEntry["destination"];

export type FileFindResult = StandardSchemaV1InferOutput<
  (typeof inboxRpcContract)["find_file"]["output"]
>;
export type FiledFind = FileFindResult["filed"];

export type PrsListResult = StandardSchemaV1InferOutput<
  (typeof inboxRpcContract)["prs_list"]["output"]
>;
export type PrEntry = PrsListResult["pullRequests"][number];
export type PrProblem = PrsListResult["problems"][number];
export type PrCheck = PrEntry["pullRequest"]["checks"]["failing"][number];
export type PrActionAvailability = PrEntry["actions"][number];
export type PrAction = PrActionAvailability["action"];
export type PrPhase = PrEntry["phase"];

export type PrActionOutput = StandardSchemaV1InferOutput<
  (typeof inboxRpcContract)["pr_action"]["output"]
>;

export type SweepStateResult = StandardSchemaV1InferOutput<
  (typeof inboxRpcContract)["sweep_state"]["output"]
>;
export type HeldThread = SweepStateResult["held"][number];
export type ShelfResurfacing = SweepStateResult["resurfacing"][number];
export type ShelfAskAction = ShelfResurfacing["ask"]["actions"][number];
export type ThreadPressAction = ShelfAskAction["action"];

export type ThreadPressResult = StandardSchemaV1InferOutput<
  (typeof inboxRpcContract)["thread_press"]["output"]
>;

export type ItemKind = InboxItem["kind"];
export type VerificationState = InboxItem["verification"];
