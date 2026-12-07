import { z } from "zod";
import {
  answerRouteSchema,
  type ItemKind,
  itemKindSchema,
  type SuggestedAnswer,
} from "../store/types.js";

export const EXTRACTION_CLOSURE_HOWS = ["answered", "handled"] as const;
export type ExtractionClosureHow =
  (typeof EXTRACTION_CLOSURE_HOWS)[number];

const extractedAnswerSchema = z.object({
  label: z.string().min(1),
  text: z.string().min(1).optional(),
  route: answerRouteSchema.default("thread"),
});

const extractedItemSchema = z.object({
  id: z.string().min(1).optional(),
  kind: itemKindSchema,
  text: z.string().min(1),
  detail: z.string().min(1).optional(),
  blocking: z.boolean().optional(),
  premise: z.string().min(1).optional(),
  answers: z.array(extractedAnswerSchema).default([]),
});

const extractedClosureSchema = z.object({
  id: z.string().min(1),
  how: z.enum(EXTRACTION_CLOSURE_HOWS),
  evidence: z.string().min(1).optional(),
});

const envelopeSchema = z.object({
  items: z.array(z.unknown()).default([]),
  closed: z.array(z.unknown()).default([]),
});

export interface ExtractedItem {
  id?: string;
  kind: ItemKind;
  text: string;
  detail?: string;
  blocking?: boolean;
  premise?: string;
  answers: SuggestedAnswer[];
}

export interface ExtractedClosure {
  id: string;
  how: ExtractionClosureHow;
  evidence?: string;
}

export interface ExtractionOutput {
  items: ExtractedItem[];
  closed: ExtractedClosure[];
  dropped: number;
}

export function parseExtractionOutput(
  raw: string,
): ExtractionOutput | undefined {
  const json = extractJson(raw);
  if (json === undefined) return undefined;

  const envelope = envelopeSchema.safeParse(json);
  if (!envelope.success) return undefined;

  const items: ExtractedItem[] = [];
  const closed: ExtractedClosure[] = [];
  let dropped = 0;

  for (const entry of envelope.data.items) {
    const parsed = extractedItemSchema.safeParse(entry);
    if (!parsed.success) {
      dropped += 1;
      continue;
    }
    const { answers, ...rest } = parsed.data;
    items.push({
      ...rest,
      answers: answers.map((answer) => ({
        label: answer.label,
        text: answer.text ?? answer.label,
        route: answer.route,
      })),
    });
  }

  for (const entry of envelope.data.closed) {
    const parsed = extractedClosureSchema.safeParse(entry);
    if (!parsed.success) {
      dropped += 1;
      continue;
    }
    closed.push(parsed.data);
  }

  return { items, closed, dropped };
}

function extractJson(raw: string): unknown {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/iu.exec(raw);
  const body = (fenced?.[1] ?? raw).trim();
  const start = body.indexOf("{");
  const end = body.lastIndexOf("}");
  if (start === -1 || end <= start) return undefined;
  try {
    return JSON.parse(body.slice(start, end + 1));
  } catch {
    return undefined;
  }
}
