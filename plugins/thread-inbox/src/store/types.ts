import { z } from "zod";

const isoInstant = z.string().refine(
  (value) => !Number.isNaN(Date.parse(value)),
  { message: "expected an ISO-8601 instant" },
);

export const ITEM_KINDS = [
  "ask",
  "offer",
  "your-task",
  "find",
  "status",
  "pr",
] as const;
export type ItemKind = (typeof ITEM_KINDS)[number];
export const itemKindSchema = z.enum(ITEM_KINDS);

export const ITEM_STATUSES = ["open", "closed"] as const;
export type ItemStatus = (typeof ITEM_STATUSES)[number];
export const itemStatusSchema = z.enum(ITEM_STATUSES);

export const VERIFICATION_STATES = [
  "unverified",
  "verifying",
  "verified",
  "refuted",
] as const;
export type VerificationState = (typeof VERIFICATION_STATES)[number];
export const verificationStateSchema = z.enum(VERIFICATION_STATES);

export const ANSWER_ROUTES = ["thread", "child"] as const;
export type AnswerRoute = (typeof ANSWER_ROUTES)[number];
export const answerRouteSchema = z.enum(ANSWER_ROUTES);

export const suggestedAnswerSchema = z.object({
  label: z.string().min(1),
  text: z.string().min(1),
  route: answerRouteSchema,
});
export type SuggestedAnswer = z.infer<typeof suggestedAnswerSchema>;

export const CLOSURE_HOWS = [
  "answered",
  "handled",
  "resolved-elsewhere",
  "moot",
  "premise-refuted",
  "archived",
] as const;
export type ClosureHow = (typeof CLOSURE_HOWS)[number];
export const closureHowSchema = z.enum(CLOSURE_HOWS);

export const itemClosureSchema = z.object({
  how: closureHowSchema,
  evidence: z.string().min(1).optional(),
  at: isoInstant,
});
export type ItemClosure = z.infer<typeof itemClosureSchema>;

export const PULL_REQUEST_FORGES = ["forgejo", "github"] as const;
export type PullRequestForge = (typeof PULL_REQUEST_FORGES)[number];
export const pullRequestForgeSchema = z.enum(PULL_REQUEST_FORGES);

export const pullRequestRefSchema = z.object({
  forge: pullRequestForgeSchema,
  host: z.string().min(1),
  repo: z.string().min(1),
  number: z.number().int().positive(),
  url: z.string().min(1),
  title: z.string().min(1),
  branch: z.string().min(1),
  baseBranch: z.string().min(1),
});
export type PullRequestRef = z.infer<typeof pullRequestRefSchema>;

export const itemPickerSchema = z.object({
  interactionId: z.string().min(1),
  questionId: z.string().min(1),
});
export type ItemPicker = z.infer<typeof itemPickerSchema>;

export const itemSchema = z.object({
  id: z.string().min(1),
  threadId: z.string().min(1),
  kind: itemKindSchema,
  text: z.string().min(1),
  detail: z.string().optional(),
  pullRequest: pullRequestRefSchema.optional(),
  picker: itemPickerSchema.optional(),
  answers: z.array(suggestedAnswerSchema),
  blocking: z.boolean(),
  premise: z.string().optional(),
  verification: verificationStateSchema,
  verificationEvidence: z.string().optional(),
  notifyPending: z.boolean().default(false),
  status: itemStatusSchema,
  createdAt: isoInstant,
  updatedAt: isoInstant,
  lastSeenAt: isoInstant,
  closedAt: isoInstant.optional(),
  closure: itemClosureSchema.optional(),
});
export type Item = z.infer<typeof itemSchema>;

export const newItemSchema = z.object({
  threadId: z.string().min(1),
  kind: itemKindSchema,
  text: z.string().min(1),
  detail: z.string().optional(),
  pullRequest: pullRequestRefSchema.optional(),
  picker: itemPickerSchema.optional(),
  answers: z.array(suggestedAnswerSchema).default([]),
  blocking: z.boolean().default(false),
  premise: z.string().optional(),
});
export type NewItem = z.input<typeof newItemSchema>;

export const itemPatchSchema = z
  .object({
    text: z.string().min(1),
    detail: z.string(),
    pullRequest: pullRequestRefSchema,
    picker: itemPickerSchema,
    answers: z.array(suggestedAnswerSchema),
    blocking: z.boolean(),
    premise: z.string(),
    verification: verificationStateSchema,
    verificationEvidence: z.string().nullable(),
    notifyPending: z.boolean(),
    lastSeenAt: isoInstant,
  })
  .partial();
export type ItemPatch = z.infer<typeof itemPatchSchema>;

export function applyItemPatch(
  current: Item,
  patch: ItemPatch,
  at: string,
): Item {
  const { verificationEvidence, ...rest } = patch;
  const next: Item = { ...current, ...rest, updatedAt: at };
  if (verificationEvidence === null) {
    delete next.verificationEvidence;
  } else if (verificationEvidence !== undefined) {
    next.verificationEvidence = verificationEvidence;
  }
  return itemSchema.parse(next);
}

export const itemQuerySchema = z
  .object({
    threadId: z.string().min(1),
    threadIds: z.array(z.string().min(1)),
    kinds: z.array(itemKindSchema),
    status: itemStatusSchema.or(z.literal("all")),
  })
  .partial();
export type ItemQuery = z.input<typeof itemQuerySchema>;

export const itemClosureInputSchema = itemClosureSchema.omit({ at: true });
export type ItemClosureInput = z.infer<typeof itemClosureInputSchema>;

export const CHANGELOG_KINDS = [
  "answer-sent",
  "child-started",
  "item-created",
  "item-closed",
  "item-reopened",
  "thread-archived",
  "thread-unarchived",
  "thread-shelved",
  "thread-unshelved",
  "thread-nudged",
  "find-filed",
  "pr-merged",
] as const;
export type ChangelogKind = (typeof CHANGELOG_KINDS)[number];
export const changelogKindSchema = z.enum(CHANGELOG_KINDS);

export const changelogEventSchema = z.object({
  id: z.string().min(1),
  seq: z.number().int().positive(),
  at: isoInstant,
  kind: changelogKindSchema,
  threadId: z.string().min(1),
  itemId: z.string().min(1).optional(),
  reason: z.string().min(1),
});
export type ChangelogEvent = z.infer<typeof changelogEventSchema>;

export const ITEM_CREATED_REASON_CHARS = 160;

export function itemCreatedReason(
  item: Pick<Item, "kind" | "text">,
): string {
  const line = `${item.kind}: ${item.text.trim().replace(/\s+/gu, " ")}`;
  return line.length <= ITEM_CREATED_REASON_CHARS
    ? line
    : `${line.slice(0, ITEM_CREATED_REASON_CHARS - 1)}…`;
}

export const newChangelogEventSchema = z.object({
  kind: changelogKindSchema,
  threadId: z.string().min(1),
  itemId: z.string().min(1).optional(),
  reason: z.string().min(1),
});
export type NewChangelogEvent = z.infer<typeof newChangelogEventSchema>;

export const changelogQuerySchema = z
  .object({
    threadId: z.string().min(1),
    kinds: z.array(changelogKindSchema),
    limit: z.number().int().positive().max(1000),
  })
  .partial();
export type ChangelogQuery = z.input<typeof changelogQuerySchema>;

export class StoreError extends Error {
  constructor(
    readonly code: "not-found",
    message: string,
  ) {
    super(message);
    this.name = "StoreError";
  }
}

export interface InboxStore {
  createItem(input: NewItem): Promise<Item>;
  getItem(id: string): Promise<Item | undefined>;
  listItems(query?: ItemQuery): Promise<Item[]>;
  updateItem(id: string, patch: ItemPatch): Promise<Item>;
  closeItem(id: string, closure: ItemClosureInput): Promise<Item>;
  reopenItem(id: string, reason?: string): Promise<Item>;
  appendEvent(input: NewChangelogEvent): Promise<ChangelogEvent>;
  listEvents(query?: ChangelogQuery): Promise<ChangelogEvent[]>;
}

export interface StoreDeps {
  now?: () => Date;
  newId?: () => string;
}
