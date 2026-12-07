import { z } from "zod";
import { prObservationSchema } from "./types.js";

export const prTargetSchema = z.object({
  path: z.string().min(1),
  branch: z.string().min(1),
  number: z.number().int().positive().optional(),
});
export type PrTarget = z.infer<typeof prTargetSchema>;

export const observePullRequestsInputSchema = z.object({
  targets: z.array(prTargetSchema).min(1).max(100),
});
export type ObservePullRequestsInput = z.infer<
  typeof observePullRequestsInputSchema
>;

export const observedPullRequestSchema = z.object({
  path: z.string().min(1),
  branch: z.string().min(1),
  number: z.number().int().positive().nullable(),
  pr: prObservationSchema.nullable(),
  problem: z.string().min(1).nullable(),
});
export type ObservedPullRequest = z.infer<typeof observedPullRequestSchema>;

export const observePullRequestsOutputSchema = z.object({
  results: z.array(observedPullRequestSchema),
});
export type ObservePullRequestsOutput = z.infer<
  typeof observePullRequestsOutputSchema
>;

export const prHostContract = {
  observePullRequests: {
    input: observePullRequestsInputSchema,
    output: observePullRequestsOutputSchema,
  },
};
