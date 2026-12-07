import { z } from "zod";

const isoInstant = z.string().refine(
  (value) => !Number.isNaN(Date.parse(value)),
  { message: "expected an ISO-8601 instant" },
);

export const FORGES = ["forgejo", "github"] as const;
export type Forge = (typeof FORGES)[number];
export const forgeSchema = z.enum(FORGES);

export const FORGE_LABELS = {
  forgejo: "Forgejo",
  github: "GitHub",
} as const satisfies Record<Forge, string>;

export const planDestinationSchema = z.object({
  kind: z.literal("plan"),
  hostId: z.string().min(1),
  root: z.string().min(1),
  plan: z.string().min(1),
  node: z.string().min(1),
  label: z.string().min(1),
});
export type PlanDestination = z.infer<typeof planDestinationSchema>;

export const noPlanDestinationSchema = z.object({
  kind: z.literal("no-plan"),
  hostId: z.string().min(1),
  root: z.string().min(1),
  label: z.string().min(1),
});
export type NoPlanDestination = z.infer<typeof noPlanDestinationSchema>;

export const forgeDestinationSchema = z.object({
  kind: z.literal("forge"),
  hostId: z.string().min(1),
  path: z.string().min(1),
  forge: forgeSchema,
  host: z.string().min(1),
  repo: z.string().min(1),
  because: z.string().min(1),
  label: z.string().min(1),
});
export type ForgeDestination = z.infer<typeof forgeDestinationSchema>;

export const unavailableDestinationSchema = z.object({
  kind: z.literal("unavailable"),
  reason: z.string().min(1),
});
export type UnavailableDestination = z.infer<
  typeof unavailableDestinationSchema
>;

export const filingDestinationSchema = z.discriminatedUnion("kind", [
  planDestinationSchema,
  noPlanDestinationSchema,
  forgeDestinationSchema,
  unavailableDestinationSchema,
]);
export type FilingDestination = z.infer<typeof filingDestinationSchema>;

export const fileableDestinationSchema = z.discriminatedUnion("kind", [
  planDestinationSchema,
  noPlanDestinationSchema,
  forgeDestinationSchema,
]);
export type FileableDestination = z.infer<typeof fileableDestinationSchema>;

export const filedReferenceSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("task"), taskId: z.string().min(1) }),
  z.object({ kind: z.literal("issue"), url: z.string().min(1) }),
]);
export type FiledReference = z.infer<typeof filedReferenceSchema>;

export const filedFindSchema = z.object({
  destination: fileableDestinationSchema,
  reference: filedReferenceSchema,
  filedAt: isoInstant,
});
export type FiledFind = z.infer<typeof filedFindSchema>;

export const findDestinationEntrySchema = z.object({
  itemId: z.string().min(1),
  threadId: z.string().min(1),
  destination: filingDestinationSchema,
});
export type FindDestinationEntry = z.infer<typeof findDestinationEntrySchema>;

export const findDestinationsQuerySchema = z
  .object({ threadId: z.string().min(1) })
  .partial();
export type FindDestinationsQuery = z.infer<typeof findDestinationsQuerySchema>;

export const fileFindInputSchema = z.object({
  itemId: z.string().min(1),
  destination: filingDestinationSchema,
});
export type FileFindInput = z.infer<typeof fileFindInputSchema>;

export class FilingError extends Error {
  constructor(
    readonly code:
      | "item-missing"
      | "item-closed"
      | "not-a-find"
      | "no-destination"
      | "filing-failed",
    message: string,
  ) {
    super(message);
    this.name = "FilingError";
  }
}
