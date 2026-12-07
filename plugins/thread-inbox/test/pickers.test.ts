import { describe, expect, it } from "vitest";
import {
  isLivePicker,
  parsePicker,
  pickerClosure,
  pickerItemFields,
  pickerKey,
} from "../src/pending/picker.js";
import {
  askUserQuestionInteraction,
  DATABASE_QUESTION,
  type PickerSpec,
  userQuestionInteraction,
} from "./picker-fixtures.js";

function questionOf(spec: PickerSpec, index = 0) {
  const picker = parsePicker(askUserQuestionInteraction(spec));
  if (picker === undefined) throw new Error("expected a picker");
  const question = picker.questions[index];
  if (question === undefined) throw new Error("expected a question");
  return { picker, question };
}

describe("given a pending ask_question picker", () => {
  it("then its questions are read with their order, short labels and options", () => {
    const picker = parsePicker(askUserQuestionInteraction(DATABASE_QUESTION));

    expect(picker).toBeDefined();
    expect(picker?.status).toBe("pending");
    expect(isLivePicker(picker!)).toBe(true);
    expect(picker?.questions).toHaveLength(1);
    expect(picker?.questions[0]).toMatchObject({
      prompt: "Which database should the migration target?",
      headline: "Database",
      multiSelect: false,
      allowFreeText: true,
      picker: { interactionId: "pint_1", questionId: "q0" },
    });
    expect(picker?.questions[0]?.options.map((option) => option.label)).toEqual([
      "Shared Postgres (Recommended)",
      "Local SQLite",
    ]);
  });

  it("then one item per question carries the headline, the question in its explanation and the recommended answer first", () => {
    const { question } = questionOf(DATABASE_QUESTION);

    const fields = pickerItemFields(question);

    expect(fields.text).toBe("Database");
    expect(fields.detail).toContain(
      "Which database should the migration target?",
    );
    expect(fields.detail).toContain(
      "Shared Postgres (Recommended) — Use the Postgres this project already runs.",
    );
    expect(fields.detail).toContain("Local SQLite — Keep it in the worktree.");
    expect(fields.detail).toContain("answer in your own words");
    expect(fields.answers).toEqual([
      {
        label: "Shared Postgres (Recommended)",
        text: "Shared Postgres",
        route: "thread",
      },
      {
        label: "Local SQLite",
        text: "Local SQLite",
        route: "thread",
      },
    ]);
  });

  it("then a question with no short label falls back to the picker title, then to the prompt", () => {
    const picker = parsePicker(
      askUserQuestionInteraction({
        interactionId: "pint_2",
        title: "Two questions",
        questions: [
          { prompt: "First question?", shortLabel: undefined },
          { prompt: "Second question?", shortLabel: "Second" },
        ],
      }),
    );

    expect(picker?.questions.map((question) => question.headline)).toEqual([
      "Two questions",
      "Second",
    ]);

    const long = parsePicker(
      userQuestionInteraction({
        interactionId: "pint_3",
        questions: [{ prompt: "Where should it live?", shortLabel: undefined }],
      }),
    );
    expect(long?.questions[0]?.headline).toBe("Where should it live?");
  });

  it("then a multi-select question offers no single-press answer and says so", () => {
    const { question } = questionOf({
      interactionId: "pint_4",
      questions: [
        {
          prompt: "Which checks should run?",
          shortLabel: "Checks",
          multiSelect: true,
          options: [
            { value: "q0o0", label: "Lint" },
            { value: "q0o1", label: "Test" },
          ],
        },
      ],
    });

    const fields = pickerItemFields(question);
    expect(fields.answers).toEqual([]);
    expect(fields.detail).toContain("takes several answers");
    expect(fields.detail).toContain("- Lint");
  });

  it("then a provider's own user question is read the same way", () => {
    const picker = parsePicker(
      userQuestionInteraction({
        interactionId: "pint_5",
        questions: [
          {
            prompt: "Which library?",
            options: [
              { value: "q0o0", label: "zod" },
              { value: "q0o1", label: "valibot" },
            ],
          },
        ],
      }),
    );

    expect(picker?.questions.map((question) => question.headline)).toEqual([
      "Which library?",
    ]);
    expect(picker?.questions[0]?.options.map((option) => option.label)).toEqual([
      "zod",
      "valibot",
    ]);
  });
});

describe("given an interaction that is not an ask_question picker", () => {
  it("then a provider extension card, an approval and another plugin's card are all ignored", () => {
    expect(
      parsePicker({
        id: "pint_x",
        status: "pending",
        payload: {
          kind: "approval",
          subject: { kind: "command", itemId: "i", command: "rm -rf /" },
          reason: null,
          availableDecisions: ["deny"],
        },
      }),
    ).toBeUndefined();

    expect(
      parsePicker({
        id: "pint_y",
        status: "pending",
        payload: {
          kind: "provider-pi/extension-ui",
          title: "An alarm question",
          data: { requestId: "r", method: "input" },
        },
        origin: { kind: "provider", providerId: "pi", providerRequestId: "r" },
      }),
    ).toBeUndefined();

    expect(
      parsePicker(
        askUserQuestionInteraction({ ...DATABASE_QUESTION, pluginId: "secrets" }),
      ),
    ).toBeUndefined();

    expect(parsePicker({ garbage: true })).toBeUndefined();
  });
});

describe("given a picker that has settled", () => {
  it("then an answered picker closes as answered with the answer it recorded", () => {
    const { picker, question } = questionOf({
      ...DATABASE_QUESTION,
      status: "resolved",
      answer: "Local SQLite",
    });

    expect(isLivePicker(picker)).toBe(false);
    expect(pickerClosure(picker, question)).toEqual({
      how: "answered",
      evidence: "answered in the thread: Local SQLite",
    });
  });

  it("then a dismissed, expired or withdrawn picker closes as moot with the plain reason", () => {
    const cases: [string | null, string][] = [
      ["user", "the question was dismissed without an answer"],
      ["timeout", "the question expired before it was answered"],
      ["request-aborted", "the question was withdrawn before it was answered"],
      ["thread-stopped", "the thread stopped before the question was answered"],
      ["something-new", "the question was withdrawn before it was answered"],
    ];

    for (const [reason, evidence] of cases) {
      const { picker, question } = questionOf({
        ...DATABASE_QUESTION,
        status: "interrupted",
        statusReason: reason,
      });
      expect(pickerClosure(picker, question)).toEqual({ how: "moot", evidence });
    }
  });

  it("then a picker still pending closes nothing, whatever the question", () => {
    const { picker, question } = questionOf(DATABASE_QUESTION);

    expect(pickerClosure(picker, question)).toBeUndefined();
    expect(pickerClosure(picker, undefined)).toEqual({
      how: "moot",
      evidence: "the question is no longer part of its picker",
    });
  });

  it("then a provider answer records the chosen option's label", () => {
    const interaction = userQuestionInteraction(
      DATABASE_QUESTION,
    ) as Record<string, unknown>;
    interaction.status = "resolved";
    interaction.resolution = {
      kind: "user_answer",
      answers: { q0: { selected: ["q0o1"] } },
    };

    const picker = parsePicker(interaction);
    const question = picker?.questions[0];
    if (picker === undefined || question === undefined) {
      throw new Error("expected a picker");
    }

    expect(pickerClosure(picker, question)).toEqual({
      how: "answered",
      evidence: "answered in the thread: Local SQLite",
    });
  });

  it("then a provider's free text is kept as the answer", () => {
    const interaction = userQuestionInteraction(
      DATABASE_QUESTION,
    ) as Record<string, unknown>;
    interaction.status = "resolved";
    interaction.resolution = {
      kind: "user_answer",
      answers: { q0: { selected: [], freeText: "the one on the NAS" } },
    };

    const picker = parsePicker(interaction);
    const question = picker?.questions[0];
    if (picker === undefined || question === undefined) {
      throw new Error("expected a picker");
    }

    expect(pickerClosure(picker, question)?.evidence).toBe(
      "answered in the thread: the one on the NAS",
    );
  });
});

describe("given the identity of a picker item", () => {
  it("then it names the interaction and the question", () => {
    expect(pickerKey({ interactionId: "pint_1", questionId: "q0" })).not.toBe(
      pickerKey({ interactionId: "pint_1", questionId: "q1" }),
    );
    expect(pickerKey({ interactionId: "pint_1", questionId: "q0" })).toBe(
      pickerKey({ interactionId: "pint_1", questionId: "q0" }),
    );
  });
});
