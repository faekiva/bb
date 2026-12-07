import { z } from "zod";

const isoInstant = z.string().refine(
  (value) => !Number.isNaN(Date.parse(value)),
  { message: "expected an ISO-8601 instant" },
);

export const gitCommitSchema = z.object({
  sha: z.string().min(1),
  at: isoInstant,
  subject: z.string().min(1),
  body: z.string(),
  paths: z.array(z.string().min(1)),
});
export type GitCommit = z.infer<typeof gitCommitSchema>;

export const workspaceStateInputSchema = z.object({
  path: z.string().min(1),
});
export type WorkspaceStateInput = z.infer<typeof workspaceStateInputSchema>;

export const workspaceStateSchema = z.object({
  path: z.string().min(1),
  root: z.string().min(1).nullable(),
  branch: z.string().min(1).nullable(),
  defaultBranch: z.string().min(1).nullable(),
  uncommitted: z.array(z.string().min(1)),
  uncommittedDiff: z.string(),
  unpushed: z.array(gitCommitSchema),
  problem: z.string().min(1).nullable(),
});
export type WorkspaceState = z.infer<typeof workspaceStateSchema>;

export const landedSinceInputSchema = z.object({
  path: z.string().min(1),
  since: isoInstant,
  probePaths: z.array(z.string().min(1)).max(50),
});
export type LandedSinceInput = z.infer<typeof landedSinceInputSchema>;

export const landedSinceSchema = z.object({
  commits: z.array(gitCommitSchema),
  paths: z.array(
    z.object({
      path: z.string().min(1),
      exists: z.boolean(),
    }),
  ),
  problem: z.string().min(1).nullable(),
});
export type LandedSince = z.infer<typeof landedSinceSchema>;

export const sweepHostContract = {
  workspaceState: {
    input: workspaceStateInputSchema,
    output: workspaceStateSchema,
  },
  landedSince: {
    input: landedSinceInputSchema,
    output: landedSinceSchema,
  },
};
