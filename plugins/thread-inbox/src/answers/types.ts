import { z } from "zod";
import { answerRouteSchema } from "../store/types.js";

export const ANSWER_UNDO_WINDOW_MS = 3_000;

const isoInstant = z
  .string()
  .refine((value) => !Number.isNaN(Date.parse(value)), {
    message: "expected an ISO-8601 instant",
  });

export const answerPressSchema = z.object({
  itemId: z.string().min(1),
  text: z.string().trim().min(1),
  route: answerRouteSchema,
});
export type AnswerPress = z.infer<typeof answerPressSchema>;

export const pendingAnswerSchema = z.object({
  itemId: z.string().min(1),
  threadId: z.string().min(1),
  text: z.string().min(1),
  route: answerRouteSchema,
  pressedAt: isoInstant,
  undoUntil: isoInstant,
});
export type PendingAnswer = z.infer<typeof pendingAnswerSchema>;

export const answersPendingQuerySchema = z
  .object({ threadId: z.string().min(1) })
  .partial();
export type AnswersPendingQuery = z.infer<typeof answersPendingQuerySchema>;

export const answerUndoInputSchema = z.object({
  itemId: z.string().min(1),
});
export type AnswerUndoInput = z.infer<typeof answerUndoInputSchema>;

export class AnswerError extends Error {
  constructor(
    readonly code: "item-missing" | "item-closed",
    message: string,
  ) {
    super(message);
    this.name = "AnswerError";
  }
}
