import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

const threadScopeSchema = z
  .object({
    threadId: z.string().min(1),
    environmentId: z.string().min(1),
  })
  .strict();

const requirementsFileSchema = z
  .object({
    path: z.string().min(1),
    content: z.string(),
    sha256: z.string(),
    touchedAtMs: z.number(),
    touch: z.enum(["read", "edited", "touched"]),
  })
  .strict();

export const requirementsInlineRpcContract = defineRpcContract({
  list: {
    input: threadScopeSchema,
    output: z.object({ files: z.array(requirementsFileSchema) }).strict(),
  },
  save: {
    input: threadScopeSchema
      .extend({
        path: z.string().min(1),
        content: z.string(),
        expectedSha256: z.string().nullable(),
      })
      .strict(),
    output: z.discriminatedUnion("outcome", [
      z.object({ outcome: z.literal("saved"), sha256: z.string() }).strict(),
      z
        .object({
          outcome: z.literal("conflict"),
          currentSha256: z.string().nullable(),
          content: z.string().nullable(),
        })
        .strict(),
    ]),
  },
});
