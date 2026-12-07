import { z } from "zod";
import type {
  ItemClosureInput,
  ItemPicker,
  SuggestedAnswer,
} from "../store/types.js";

export const PICKER_PLUGIN_ID = "ask-user-question";

const HEADLINE_CHARS = 90;

const pickerOptionSchema = z.object({
  value: z.string().min(1),
  label: z.string().min(1),
  description: z.string().min(1).optional(),
  preview: z.string().min(1).optional(),
});
export type PickerOption = z.infer<typeof pickerOptionSchema>;

const pickerQuestionSchema = z.object({
  id: z.string().min(1).optional(),
  prompt: z.string().min(1),
  shortLabel: z.string().min(1).optional(),
  multiSelect: z.boolean().optional(),
  options: z.array(pickerOptionSchema).optional(),
  allowFreeText: z.boolean().optional(),
});
type RawQuestion = z.infer<typeof pickerQuestionSchema>;

const pickerEnvelopeSchema = z.object({
  id: z.string().min(1),
  status: z.enum(["pending", "resolving", "resolved", "interrupted"]),
  statusReason: z.string().nullable().optional(),
  payload: z.object({ kind: z.string().min(1) }).passthrough(),
  origin: z
    .object({
      kind: z.string().optional(),
      pluginId: z.string().min(1).optional(),
    })
    .passthrough()
    .optional(),
  resolution: z.unknown().optional(),
});

const askUserQuestionPayloadSchema = z.object({
  kind: z.literal("plugin"),
  title: z.string().min(1).optional(),
  data: z.object({ questions: z.array(pickerQuestionSchema).min(1) }).passthrough(),
});

const userQuestionPayloadSchema = z.object({
  kind: z.literal("user_question"),
  questions: z.array(pickerQuestionSchema).min(1),
});

export interface PickerQuestion {
  picker: ItemPicker;
  prompt: string;
  headline: string;
  multiSelect: boolean;
  allowFreeText: boolean;
  options: PickerOption[];
}

export interface PendingPicker {
  interactionId: string;
  status: "pending" | "resolving" | "resolved" | "interrupted";
  statusReason: string | null;
  questions: PickerQuestion[];
  answers: ReadonlyMap<string, string>;
}

export interface PickerItemFields {
  text: string;
  detail: string;
  answers: SuggestedAnswer[];
}

export function parsePicker(interaction: unknown): PendingPicker | undefined {
  const envelope = pickerEnvelopeSchema.safeParse(interaction);
  if (!envelope.success) return undefined;

  const picker = pickerQuestions(envelope.data.payload, envelope.data.origin);
  if (picker === undefined) return undefined;

  const questions: PickerQuestion[] = picker.questions.map((question, index) => {
    const questionId = question.id ?? `q${String(index)}`;
    return {
      picker: {
        interactionId: envelope.data.id,
        questionId,
      },
      prompt: question.prompt,
      headline: question.shortLabel ?? picker.title ?? headlineOf(question.prompt),
      multiSelect: question.multiSelect ?? false,
      allowFreeText: question.allowFreeText ?? true,
      options: question.options ?? [],
    };
  });
  if (questions.length === 0) return undefined;

  return {
    interactionId: envelope.data.id,
    status: envelope.data.status,
    statusReason: envelope.data.statusReason ?? null,
    questions,
    answers: answeredQuestions(
      envelope.data.resolution,
      questions,
      picker.questions,
    ),
  };
}

export function pickerKey(picker: ItemPicker): string {
  return `${picker.interactionId}\u0000${picker.questionId}`;
}

export function isLivePicker(picker: PendingPicker): boolean {
  return picker.status === "pending" || picker.status === "resolving";
}

export function pickerItemFields(question: PickerQuestion): PickerItemFields {
  return {
    text: question.headline,
    detail: pickerDetail(question),
    answers: question.multiSelect ? [] : questionAnswers(question),
  };
}

export function pickerClosure(
  picker: PendingPicker,
  question: PickerQuestion | undefined,
): ItemClosureInput | undefined {
  if (isLivePicker(picker)) {
    if (question !== undefined) return undefined;
    return {
      how: "moot",
      evidence: "the question is no longer part of its picker",
    };
  }
  if (picker.status === "resolved") {
    const answer =
      question === undefined
        ? undefined
        : picker.answers.get(question.picker.questionId);
    return {
      how: "answered",
      evidence:
        answer === undefined
          ? "answered in the thread"
          : `answered in the thread: ${answer}`,
    };
  }
  return { how: "moot", evidence: cancelledEvidence(picker.statusReason) };
}

const CANCEL_EVIDENCE: Readonly<Record<string, string>> = {
  user: "the question was dismissed without an answer",
  timeout: "the question expired before it was answered",
  "request-aborted": "the question was withdrawn before it was answered",
  "thread-stopped": "the thread stopped before the question was answered",
  "thread-deleted": "the thread was deleted before the question was answered",
  "plugin-disposed": "the question closed when its plugin restarted",
  "server-restarted": "the question closed when bb restarted",
};

function cancelledEvidence(reason: string | null): string {
  const known = reason === null ? undefined : CANCEL_EVIDENCE[reason];
  return known ?? "the question was withdrawn before it was answered";
}

function pickerQuestions(
  payload: { kind: string } & Record<string, unknown>,
  origin: { pluginId?: string | undefined } | undefined,
): { title: string | undefined; questions: RawQuestion[] } | undefined {
  if (payload.kind === "user_question") {
    const parsed = userQuestionPayloadSchema.safeParse(payload);
    return parsed.success
      ? { title: undefined, questions: parsed.data.questions }
      : undefined;
  }
  if (payload.kind !== "plugin") return undefined;
  if (origin?.pluginId !== PICKER_PLUGIN_ID) return undefined;
  const parsed = askUserQuestionPayloadSchema.safeParse(payload);
  return parsed.success
    ? { title: parsed.data.title, questions: parsed.data.data.questions }
    : undefined;
}

function questionAnswers(question: PickerQuestion): SuggestedAnswer[] {
  return question.options.map((option) => ({
    label: option.label,
    text: answerText(option.label),
    route: "thread" as const,
  }));
}

function answerText(label: string): string {
  return label.replace(/\s*\(recommended\)$/iu, "").trim() || label;
}

function pickerDetail(question: PickerQuestion): string {
  const lines: string[] = [question.prompt];
  if (question.options.length > 0) {
    lines.push("", "Options:");
    for (const option of question.options) {
      lines.push(
        option.description === undefined
          ? `- ${option.label}`
          : `- ${option.label} — ${option.description}`,
      );
    }
  }
  if (question.multiSelect) {
    lines.push(
      "",
      "This question takes several answers: say which ones you want, since one press sends one message.",
    );
  }
  if (question.allowFreeText) {
    lines.push("", "The picker also takes an answer in your own words.");
  }
  lines.push(
    "",
    "Answering it in the thread closes this item; dismissing or letting the picker expire closes it as withdrawn.",
  );
  return lines.join("\n");
}

function headlineOf(prompt: string): string {
  const single = prompt.trim().replace(/\s+/gu, " ");
  if (single.length <= HEADLINE_CHARS) return single;
  return `${single.slice(0, HEADLINE_CHARS - 1).trimEnd()}…`;
}

function answeredQuestions(
  resolution: unknown,
  questions: readonly PickerQuestion[],
  raw: readonly RawQuestion[],
): ReadonlyMap<string, string> {
  const answers = new Map<string, string>();
  if (resolution === null || resolution === undefined) return answers;

  const pluginResolution = pluginSubmittedSchema.safeParse(resolution);
  if (pluginResolution.success) {
    const described = pluginResolution.data.description;
    if (described === undefined) return answers;
    const submitted = submittedAnswersSchema.safeParse(described.payload);
    if (submitted.success) {
      questions.forEach((question, index) => {
        const prompt = raw[index]?.prompt ?? question.prompt;
        const answer = submitted.data.answers[prompt];
        if (answer !== undefined) answers.set(question.picker.questionId, answer);
      });
      return answers;
    }
    if (described.detail !== undefined) {
      for (const line of described.detail.split("\n")) {
        const entry = /^-\s*(.+?)\s+—\s+(.+)$/u.exec(line.trim());
        if (entry === null) continue;
        const index = raw.findIndex(
          (candidate) => candidate.prompt === entry[1]?.trim(),
        );
        const question = index < 0 ? undefined : questions[index];
        if (question === undefined) continue;
        answers.set(question.picker.questionId, entry[2]?.trim() ?? "");
      }
    }
    return answers;
  }

  const userResolution = userAnswerResolutionSchema.safeParse(resolution);
  if (!userResolution.success) return answers;
  for (const question of questions) {
    const answer = userResolution.data.answers[question.picker.questionId];
    if (answer === undefined) continue;
    const chosen = answer.selected.map((value) => {
      const option = question.options.find(
        (candidate) => candidate.value === value,
      );
      return option?.label ?? value;
    });
    const text =
      chosen.length === 0
        ? (answer.freeText ?? "")
        : answer.freeText === undefined
          ? chosen.join(", ")
          : `${chosen.join(", ")}; ${answer.freeText}`;
    if (text.trim() !== "") answers.set(question.picker.questionId, text);
  }
  return answers;
}

const pluginSubmittedSchema = z.object({
  kind: z.literal("plugin_submitted"),
  description: z
    .object({
      detail: z.string().min(1).optional(),
      payload: z.unknown().optional(),
    })
    .optional(),
});

const submittedAnswersSchema = z.object({
  answers: z.record(z.string().min(1), z.string()),
});

const userAnswerResolutionSchema = z.object({
  kind: z.literal("user_answer"),
  answers: z.record(
    z.string().min(1),
    z.object({
      selected: z.array(z.string()),
      freeText: z.string().optional(),
    }),
  ),
});
