import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { focusReportSchema } from "./focus.js";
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
  changelog_list: {
    input: changelogQuerySchema,
    output: z.object({ events: z.array(changelogEventSchema) }),
  },
  focus_report: {
    input: focusReportSchema,
    output: z.object({ focusedThreadIds: z.array(z.string()) }),
  },
});
