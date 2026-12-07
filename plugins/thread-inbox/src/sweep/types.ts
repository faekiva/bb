import { z } from "zod";

const isoInstant = z.string().refine(
  (value) => !Number.isNaN(Date.parse(value)),
  { message: "expected an ISO-8601 instant" },
);

export const HOLD_CODES = [
  "running",
  "pending-interaction",
  "failed-turn",
  "empty-last-reply",
  "not-extracted",
  "open-items",
  "open-pull-request",
  "open-descendants",
  "uncommitted-work",
  "unpushed-commits",
  "workspace-unreadable",
] as const;
export type HoldCode = (typeof HOLD_CODES)[number];
export const holdCodeSchema = z.enum(HOLD_CODES);

export const holdSchema = z.object({
  code: holdCodeSchema,
  detail: z.string().min(1),
});
export type Hold = z.infer<typeof holdSchema>;

export const THREAD_PRESS_ACTIONS = [
  "nudge",
  "shelve",
  "unshelve",
  "archive",
  "unarchive",
  "keep-shelved",
] as const;
export type ThreadPressAction = (typeof THREAD_PRESS_ACTIONS)[number];
export const threadPressActionSchema = z.enum(THREAD_PRESS_ACTIONS);

export const SHELF_KEEP_ACTION: ThreadPressAction = "keep-shelved";

export const PRESS_LABELS = {
  nudge: "Nudge",
  shelve: "Shelve",
  unshelve: "Unshelve",
  archive: "Archive",
  unarchive: "Unarchive",
  "keep-shelved": "Keep shelved",
} as const satisfies Record<ThreadPressAction, string>;

export const shelfAskActionSchema = z.object({
  action: threadPressActionSchema,
  label: z.string().min(1),
  hint: z.string().min(1),
});
export type ShelfAskAction = z.infer<typeof shelfAskActionSchema>;

export const shelfAskSchema = z.object({
  text: z.string().min(1),
  actions: z.array(shelfAskActionSchema),
});
export type ShelfAsk = z.infer<typeof shelfAskSchema>;

export const shelfResurfacingSchema = z.object({
  threadId: z.string().min(1),
  title: z.string().min(1),
  shelvedAt: isoInstant,
  ask: shelfAskSchema,
});
export type ShelfResurfacing = z.infer<typeof shelfResurfacingSchema>;

export const heldThreadSchema = z.object({
  threadId: z.string().min(1),
  title: z.string().min(1),
  code: holdCodeSchema,
  detail: z.string().min(1),
  reason: z.string().min(1),
  at: isoInstant,
});
export type HeldThread = z.infer<typeof heldThreadSchema>;

export const storedSweepStateSchema = z.object({
  ranAt: isoInstant.nullable(),
  held: z.array(heldThreadSchema),
  resurfacing: z.array(shelfResurfacingSchema),
  resurfacedOn: z.record(z.string(), z.string()),
});
export type StoredSweepState = z.infer<typeof storedSweepStateSchema>;

export const EMPTY_SWEEP_STATE: StoredSweepState = {
  ranAt: null,
  held: [],
  resurfacing: [],
  resurfacedOn: {},
};

export const sweepStateOutputSchema = z.object({
  ranAt: isoInstant.nullable(),
  held: z.array(heldThreadSchema),
  resurfacing: z.array(shelfResurfacingSchema),
});
export type SweepStateOutput = z.infer<typeof sweepStateOutputSchema>;

export const threadPressInputSchema = z.object({
  threadId: z.string().min(1),
  action: threadPressActionSchema,
});
export type ThreadPressInput = z.infer<typeof threadPressInputSchema>;

export const threadPressOutputSchema = z.object({
  threadId: z.string().min(1),
  action: threadPressActionSchema,
  archivedThreadIds: z.array(z.string().min(1)),
  unarchivedThreadIds: z.array(z.string().min(1)),
  nudged: z.boolean(),
  shelved: z.boolean(),
  unshelved: z.boolean(),
});
export type ThreadPressOutput = z.infer<typeof threadPressOutputSchema>;

export class PressError extends Error {
  constructor(
    readonly code:
      | "thread-missing"
      | "not-shelved"
      | "already-archived"
      | "nothing-to-nudge",
    message: string,
  ) {
    super(message);
    this.name = "PressError";
  }
}
