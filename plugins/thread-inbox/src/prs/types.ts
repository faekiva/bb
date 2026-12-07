import { z } from "zod";
import { pullRequestForgeSchema } from "../store/types.js";

const isoInstant = z
  .string()
  .refine((value) => !Number.isNaN(Date.parse(value)), {
    message: "expected an ISO-8601 instant",
  });

export const PR_STATES = ["open", "merged", "closed"] as const;
export type PrState = (typeof PR_STATES)[number];
export const prStateSchema = z.enum(PR_STATES);

export const PR_MERGEABILITY = ["mergeable", "conflicting", "unknown"] as const;
export type PrMergeability = (typeof PR_MERGEABILITY)[number];
export const prMergeabilitySchema = z.enum(PR_MERGEABILITY);

export const PR_REVIEWS = [
  "approved",
  "changes-requested",
  "review-required",
  "none",
  "unknown",
] as const;
export type PrReview = (typeof PR_REVIEWS)[number];
export const prReviewSchema = z.enum(PR_REVIEWS);

export const PR_MERGE_STATES = [
  "clean",
  "blocked",
  "behind",
  "dirty",
  "unstable",
  "draft",
  "has-hooks",
  "unknown",
  "unreported",
] as const;
export type PrMergeState = (typeof PR_MERGE_STATES)[number];
export const prMergeStateSchema = z.enum(PR_MERGE_STATES);

export const prCheckSchema = z.object({
  name: z.string().min(1),
  url: z.string().min(1).nullable(),
  summary: z.string().min(1).nullable(),
});
export type PrCheck = z.infer<typeof prCheckSchema>;

export const prChecksSchema = z.object({
  total: z.number().int().nonnegative(),
  passing: z.number().int().nonnegative(),
  failing: z.array(prCheckSchema),
  pending: z.array(prCheckSchema),
});
export type PrChecks = z.infer<typeof prChecksSchema>;

export const prObservationSchema = z.object({
  forge: pullRequestForgeSchema,
  host: z.string().min(1),
  repo: z.string().min(1),
  number: z.number().int().positive(),
  url: z.string().min(1),
  title: z.string().min(1),
  state: prStateSchema,
  draft: z.boolean(),
  branch: z.string().min(1),
  baseBranch: z.string().min(1),
  mergeability: prMergeabilitySchema,
  mergeState: prMergeStateSchema,
  checks: prChecksSchema,
  review: prReviewSchema,
});
export type PrObservation = z.infer<typeof prObservationSchema>;

export const PR_PHASES = ["blocked", "ready", "waiting"] as const;
export type PrPhase = (typeof PR_PHASES)[number];
export const prPhaseSchema = z.enum(PR_PHASES);

export const PR_PHASE_LABELS = {
  blocked: "Blocked",
  ready: "Ready",
  waiting: "Waiting",
} as const satisfies Record<PrPhase, string>;

export const PR_ACTIONS = ["fix-check", "resolve-conflicts", "land"] as const;
export type PrAction = (typeof PR_ACTIONS)[number];
export const prActionSchema = z.enum(PR_ACTIONS);

export const PR_ACTION_LABELS = {
  "fix-check": "Fix check",
  "resolve-conflicts": "Resolve conflicts",
  land: "Land",
} as const satisfies Record<PrAction, string>;

export const prActionAvailabilitySchema = z.object({
  action: prActionSchema,
  label: z.string().min(1),
  enabled: z.boolean(),
  hint: z.string().min(1),
});
export type PrActionAvailability = z.infer<typeof prActionAvailabilitySchema>;

export const prEntrySchema = z.object({
  itemId: z.string().min(1),
  threadId: z.string().min(1),
  pullRequest: prObservationSchema,
  phase: prPhaseSchema,
  reasons: z.array(z.string().min(1)),
  actions: z.array(prActionAvailabilitySchema),
  observedAt: isoInstant,
});
export type PrEntry = z.infer<typeof prEntrySchema>;

export const prProblemSchema = z.object({
  threadId: z.string().min(1),
  problem: z.string().min(1),
});
export type PrProblem = z.infer<typeof prProblemSchema>;

export const prsListQuerySchema = z.object({ refresh: z.boolean() }).partial();
export type PrsListQuery = z.input<typeof prsListQuerySchema>;

export const prsListOutputSchema = z.object({
  pullRequests: z.array(prEntrySchema),
  problems: z.array(prProblemSchema),
  checkedAt: isoInstant,
});
export type PrsListOutput = z.infer<typeof prsListOutputSchema>;

export const prActionInputSchema = z.object({
  itemId: z.string().min(1),
  action: prActionSchema,
});
export type PrActionInput = z.infer<typeof prActionInputSchema>;

export const prActionOutputSchema = z.object({
  itemId: z.string().min(1),
  action: prActionSchema,
  childThreadId: z.string().min(1),
});
export type PrActionOutput = z.infer<typeof prActionOutputSchema>;

export class PrError extends Error {
  constructor(
    readonly code:
      | "item-missing"
      | "item-closed"
      | "not-a-pull-request"
      | "no-workspace"
      | "action-failed",
    message: string,
  ) {
    super(message);
    this.name = "PrError";
  }
}
