import { z } from "zod";
import { FORGES } from "./types.js";

export const inspectInputSchema = z.object({
  path: z.string().min(1),
  substrateDir: z.string().min(1).nullable(),
});
export type InspectInput = z.infer<typeof inspectInputSchema>;

export const filingRepoInspectionSchema = z.object({
  root: z.string().min(1),
  forge: z.enum(FORGES).nullable(),
  host: z.string().min(1).nullable(),
  repo: z.string().min(1).nullable(),
  problem: z.string().min(1).nullable(),
});
export type FilingRepoInspection = z.infer<typeof filingRepoInspectionSchema>;

export const substrateInspectionSchema = z.object({
  root: z.string().min(1),
  plans: z.array(
    z.object({
      slug: z.string().min(1),
      nodes: z.array(z.string().min(1)),
    }),
  ),
});
export type SubstrateInspection = z.infer<typeof substrateInspectionSchema>;

export const storeInspectionSchema = z.object({
  state: z.enum(["reachable", "unreachable", "unknown"]),
  reason: z.string().min(1).nullable(),
});
export type StoreInspection = z.infer<typeof storeInspectionSchema>;

export const workspacePresenceSchema = z.object({
  present: z.boolean(),
  reason: z.string().min(1).nullable(),
});
export type WorkspacePresence = z.infer<typeof workspacePresenceSchema>;

export const inspectOutputSchema = z.object({
  workspace: workspacePresenceSchema,
  repo: filingRepoInspectionSchema.nullable(),
  substrate: substrateInspectionSchema.nullable(),
  store: storeInspectionSchema,
});
export type InspectOutput = z.infer<typeof inspectOutputSchema>;

export const createPlanTaskInputSchema = z.object({
  root: z.string().min(1),
  plan: z.string().min(1),
  node: z.string().min(1),
  title: z.string().min(1),
  actor: z.string().min(1),
});
export type CreatePlanTaskInput = z.infer<typeof createPlanTaskInputSchema>;

export const createStoreTaskInputSchema = z.object({
  root: z.string().min(1),
  title: z.string().min(1),
  actor: z.string().min(1),
});
export type CreateStoreTaskInput = z.infer<
  typeof createStoreTaskInputSchema
>;

export const createIssueInputSchema = z.object({
  path: z.string().min(1),
  forge: z.enum(FORGES),
  host: z.string().min(1),
  repo: z.string().min(1),
  title: z.string().min(1),
  body: z.string(),
});
export type CreateIssueInput = z.infer<typeof createIssueInputSchema>;

export const filedTaskOutputSchema = z.object({ taskId: z.string().min(1) });
export type FiledTaskOutput = z.infer<typeof filedTaskOutputSchema>;

export const filedIssueOutputSchema = z.object({ url: z.string().min(1) });
export type FiledIssueOutput = z.infer<typeof filedIssueOutputSchema>;

export const filingHostContract = {
  inspect: { input: inspectInputSchema, output: inspectOutputSchema },
  createPlanTask: {
    input: createPlanTaskInputSchema,
    output: filedTaskOutputSchema,
  },
  createStoreTask: {
    input: createStoreTaskInputSchema,
    output: filedTaskOutputSchema,
  },
  createIssue: {
    input: createIssueInputSchema,
    output: filedIssueOutputSchema,
  },
};
