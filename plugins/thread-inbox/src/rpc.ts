import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";
import {
  answerPressSchema,
  answerUndoInputSchema,
  answersPendingQuerySchema,
  pendingAnswerSchema,
} from "./answers/types.js";
import {
  fileFindInputSchema,
  filedFindSchema,
  findDestinationEntrySchema,
  findDestinationsQuerySchema,
} from "./filing/types.js";
import { focusReportSchema } from "./focus.js";
import {
  prActionInputSchema,
  prActionOutputSchema,
  prsListOutputSchema,
  prsListQuerySchema,
} from "./prs/types.js";
import {
  inboxThreadQuerySchema,
  inboxThreadSchema,
} from "./read/inbox-threads.js";
import {
  sweepStateOutputSchema,
  threadPressInputSchema,
  threadPressOutputSchema,
} from "./sweep/types.js";
import {
  changelogEventSchema,
  changelogQuerySchema,
  itemQuerySchema,
  itemSchema,
} from "./store/types.js";

export const toJson = <T>(value: T): T =>
  JSON.parse(JSON.stringify(value)) as T;

export const inboxRpcContract = defineRpcContract({
  items_list: {
    input: itemQuerySchema,
    output: z.object({ items: z.array(itemSchema) }),
  },
  threads_list: {
    input: inboxThreadQuerySchema,
    output: z.object({ threads: z.array(inboxThreadSchema) }),
  },
  changelog_list: {
    input: changelogQuerySchema,
    output: z.object({ events: z.array(changelogEventSchema) }),
  },
  focus_report: {
    input: focusReportSchema,
    output: z.object({ focusedThreadIds: z.array(z.string()) }),
  },
  answer_send: {
    input: answerPressSchema,
    output: z.object({ pending: pendingAnswerSchema }),
  },
  answer_undo: {
    input: answerUndoInputSchema,
    output: z.object({ undone: z.boolean() }),
  },
  answers_pending: {
    input: answersPendingQuerySchema,
    output: z.object({ answers: z.array(pendingAnswerSchema) }),
  },
  find_destinations: {
    input: findDestinationsQuerySchema,
    output: z.object({ destinations: z.array(findDestinationEntrySchema) }),
  },
  find_file: {
    input: fileFindInputSchema,
    output: z.object({ filed: filedFindSchema }),
  },
  prs_list: {
    input: prsListQuerySchema,
    output: prsListOutputSchema,
  },
  pr_action: {
    input: prActionInputSchema,
    output: prActionOutputSchema,
  },
  sweep_state: {
    input: z.object({}).strict(),
    output: sweepStateOutputSchema,
  },
  thread_press: {
    input: threadPressInputSchema,
    output: threadPressOutputSchema,
  },
});
