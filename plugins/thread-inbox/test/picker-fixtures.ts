export const PICKER_THREAD = "thr-1";

export interface PickerQuestionSpec {
  id?: string;
  prompt: string;
  shortLabel?: string;
  multiSelect?: boolean;
  allowFreeText?: boolean;
  options?: { value: string; label: string; description?: string }[];
}

export interface PickerSpec {
  interactionId: string;
  threadId?: string;
  status?: "pending" | "resolving" | "resolved" | "interrupted";
  statusReason?: string | null;
  title?: string;
  questions: PickerQuestionSpec[];
  answer?: string;
  pluginId?: string;
}

export function askUserQuestionInteraction(
  spec: PickerSpec,
): Record<string, unknown> {
  return {
    id: spec.interactionId,
    threadId: spec.threadId ?? PICKER_THREAD,
    status: spec.status ?? "pending",
    statusReason: spec.statusReason ?? null,
    createdAt: 1,
    resolvedAt: spec.status === "resolved" ? 2 : null,
    payload: {
      kind: "plugin",
      title: spec.title ?? "1 question",
      data: {
        questions: spec.questions.map((question, index) => ({
          id: question.id ?? `q${String(index)}`,
          prompt: question.prompt,
          ...(question.shortLabel === undefined
            ? {}
            : { shortLabel: question.shortLabel }),
          multiSelect: question.multiSelect ?? false,
          allowFreeText: question.allowFreeText ?? true,
          options: question.options ?? [],
        })),
      },
      presentation: {
        label: { pending: "Asking a question", completed: "Asked" },
      },
    },
    origin: {
      kind: "plugin",
      pluginId: spec.pluginId ?? "ask-user-question",
      rendererId: "ask-user-question",
    },
    resolution:
      spec.status === "resolved"
        ? {
            kind: "plugin_submitted",
            description: {
              title: "Answered 1 of 1 questions",
              detail: `- ${spec.questions[0]?.prompt ?? ""} — ${spec.answer ?? "an answer"}`,
              payload: {
                questions: [],
                answers: {
                  [spec.questions[0]?.prompt ?? ""]: spec.answer ?? "an answer",
                },
              },
            },
          }
        : null,
  };
}

export function userQuestionInteraction(
  spec: PickerSpec,
): Record<string, unknown> {
  return {
    id: spec.interactionId,
    threadId: spec.threadId ?? PICKER_THREAD,
    status: spec.status ?? "pending",
    statusReason: spec.statusReason ?? null,
    turnId: "turn-1",
    providerId: "codex",
    providerThreadId: "provider-thread",
    providerRequestId: "request-1",
    payload: {
      kind: "user_question",
      questions: spec.questions.map((question, index) => ({
        id: question.id ?? `q${String(index)}`,
        prompt: question.prompt,
        multiSelect: question.multiSelect ?? false,
        allowFreeText: question.allowFreeText ?? true,
        options: (question.options ?? []).map((option) => ({
          value: option.value,
          label: option.label,
          ...(option.description === undefined
            ? {}
            : { description: option.description }),
        })),
      })),
    },
    origin: {
      kind: "provider",
      providerId: "codex",
      providerRequestId: "request-1",
    },
    resolution: null,
  };
}

export const DATABASE_QUESTION: PickerSpec = {
  interactionId: "pint_1",
  title: "Database",
  questions: [
    {
      prompt: "Which database should the migration target?",
      shortLabel: "Database",
      options: [
        {
          value: "q0o0",
          label: "Shared Postgres (Recommended)",
          description: "Use the Postgres this project already runs.",
        },
        {
          value: "q0o1",
          label: "Local SQLite",
          description: "Keep it in the worktree.",
        },
      ],
    },
  ],
  status: "pending",
};
