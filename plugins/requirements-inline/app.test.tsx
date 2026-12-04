// @vitest-environment jsdom
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import type { StandardSchemaV1InferOutput } from "@get-bb/plugin-sdk/app";
import { requirementsInlineRpcContract } from "./contract.js";

const app = await loadPluginApp(() => import("./app.js"));

afterEach(cleanup);

type SaveOutput = StandardSchemaV1InferOutput<
  (typeof requirementsInlineRpcContract)["save"]["output"]
>;

const THREAD_ID = "thr-1";
const FILE_PATH = ".agents/plans/alpha/requirements.md";
const FILE_CONTENT = `---
type: Requirements
title: "alpha"
---

# Alpha requirements

\`\`\`gherkin
@draft @functional
Scenario: 01-first-thing — the first thing holds
  Given a starting state
  When the reader looks
  Then it holds
\`\`\`

## Trailing prose

Kept as written.
`;

const BROKEN_CONTENT = FILE_CONTENT.replace(
  "Scenario: 01-first-thing — the first thing holds",
  "Scenario: the first thing holds",
);

function requirementsFile(overrides: Record<string, unknown> = {}) {
  return {
    path: FILE_PATH,
    content: FILE_CONTENT,
    sha256: "sha-1",
    touchedAtMs: 1_000,
    touch: "edited" as const,
    ...overrides,
  };
}

function render(options: {
  environment?: { id: string } | null;
  files?: readonly unknown[];
  save?: (input: unknown) => SaveOutput | Promise<SaveOutput>;
}) {
  const listResults = options.files ?? [requirementsFile()];
  return renderSlot(
    app.threadHeaderRows[0]!,
    {
      threadId: THREAD_ID,
      projectId: "proj-1",
      environment:
        options.environment === undefined
          ? { id: "env-1" }
          : options.environment,
    },
    {
      experimental_rpcContract: requirementsInlineRpcContract,
      rpc: {
        list: async () => ({ files: listResults }),
        save:
          options.save ??
          (async () => ({ outcome: "saved" as const, sha256: "sha-saved" })),
      },
    },
  );
}

async function openEditor(
  slot: ReturnType<typeof render>,
  options: { expectEntries?: boolean } = {},
) {
  await waitFor(() => {
    expect(slot.queryByText("Requirements")).not.toBeNull();
  });
  fireEvent.click(slot.getByRole("button", { name: "Expand requirements" }));
  const expectEntries = options.expectEntries ?? true;
  await waitFor(() => {
    expect(
      expectEntries
        ? slot.queryByText("01")
        : slot.queryByRole("textbox", { name: `Edit ${FILE_PATH}` }),
    ).not.toBeNull();
  });
}

function savedContent(slot: ReturnType<typeof render>): string | undefined {
  const call = slot.inspection.rpcCalls.filter(
    (candidate) => candidate.method === "save",
  ).at(-1);
  const input = call?.input as { content?: string } | undefined;
  return input?.content;
}

describe("requirements inline row", () => {
  it("renders nothing for a thread without an environment", async () => {
    const slot = render({ environment: null });
    await waitFor(() => {
      expect(slot.inspection.rpcCalls).toEqual([]);
    });
    expect(slot.container.textContent).toBe("");
  });

  it("renders nothing when the agent touched no requirements.md", async () => {
    const slot = render({ files: [] });
    await waitFor(() => {
      expect(slot.inspection.rpcCalls).toEqual([
        {
          method: "list",
          input: { threadId: THREAD_ID, environmentId: "env-1" },
        },
      ]);
    });
    expect(slot.container.textContent).toBe("");
  });

  it("shows the file's entries as structured blocks by default", async () => {
    const slot = render({});
    await openEditor(slot);
    expect(slot.getByText("first-thing")).toBeTruthy();
    expect(
      slot.getByText("the first thing holds"),
    ).toBeTruthy();
    expect(slot.getByText("@functional")).toBeTruthy();
    expect(slot.getByText("a starting state")).toBeTruthy();
    expect(slot.queryByRole("textbox", { name: `Edit ${FILE_PATH}` })).toBeNull();
    expect(slot.getAllByText(FILE_PATH).length).toBeGreaterThan(0);
  });

  it("labels a file the agent only touched through a command", async () => {
    const slot = render({ files: [requirementsFile({ touch: "touched" })] });
    await openEditor(slot);
    expect(slot.getByText("Touched in this thread")).toBeTruthy();
  });

  it("keeps unmodelled prose one click away", async () => {
    const slot = render({});
    await openEditor(slot);
    expect(slot.queryByText(/Kept as written\./)).toBeNull();
    fireEvent.click(
      slot.getAllByRole("button", {
        name: "Show text the editor does not model",
      })[1]!,
    );
    expect(slot.getByText(/Kept as written\./)).toBeTruthy();
  });

  it("switches to the whole markdown file and back", async () => {
    const slot = render({});
    await openEditor(slot);
    fireEvent.click(slot.getByRole("button", { name: "Edit raw markdown" }));
    const textarea = slot.getByRole("textbox", { name: `Edit ${FILE_PATH}` });
    expect(textarea).toHaveProperty("value", FILE_CONTENT);

    fireEvent.click(slot.getByRole("button", { name: "Structured view" }));
    expect(slot.queryByRole("textbox", { name: `Edit ${FILE_PATH}` })).toBeNull();
    expect(slot.getByText("first-thing")).toBeTruthy();
  });

  it("falls back to raw markdown when the file does not parse", async () => {
    const slot = render({
      files: [requirementsFile({ content: BROKEN_CONTENT })],
    });
    await openEditor(slot, { expectEntries: false });
    const textarea = slot.getByRole("textbox", { name: `Edit ${FILE_PATH}` });
    expect(textarea).toHaveProperty("value", BROKEN_CONTENT);
    expect(slot.getByText(/Line 10:/)).toBeTruthy();

    fireEvent.click(slot.getByRole("button", { name: "Structured view" }));
    expect(
      slot.getByRole("textbox", { name: `Edit ${FILE_PATH}` }),
    ).toHaveProperty("value", BROKEN_CONTENT);
    expect(slot.getByText(/Structured editing is off/)).toBeTruthy();
  });

  it("marks an edit unsaved and saves it against the opened version", async () => {
    const slot = render({});
    await openEditor(slot);

    fireEvent.click(
      slot.getByRole("button", { name: "Edit entry 01-first-thing" }),
    );
    fireEvent.change(slot.getByRole("textbox", { name: "Statement" }), {
      target: { value: "the first thing still holds" },
    });
    fireEvent.click(slot.getByRole("button", { name: "Save entry" }));

    expect(slot.getByText("Unsaved changes")).toBeTruthy();
    fireEvent.click(slot.getByRole("button", { name: "Save" }));

    await waitFor(() => {
      expect(
        slot.inspection.rpcCalls.some((call) => call.method === "save"),
      ).toBe(true);
    });
    expect(slot.inspection.rpcCalls).toContainEqual({
      method: "save",
      input: {
        threadId: THREAD_ID,
        environmentId: "env-1",
        path: FILE_PATH,
        content: FILE_CONTENT.replace(
          "Scenario: 01-first-thing — the first thing holds",
          "Scenario: 01-first-thing — the first thing still holds",
        ),
        expectedSha256: "sha-1",
      },
    });
  });

  it("adds an entry with the next append-only id", async () => {
    const slot = render({});
    await openEditor(slot);

    fireEvent.click(slot.getByRole("button", { name: "+ Add entry" }));
    fireEvent.change(slot.getByRole("textbox", { name: "Statement" }), {
      target: { value: "a second thing holds" },
    });
    fireEvent.change(slot.getByRole("textbox", { name: "Step 1 text" }), {
      target: { value: "a starting state" },
    });
    fireEvent.click(slot.getByRole("button", { name: "Add entry" }));

    expect(slot.getByText("Unsaved changes")).toBeTruthy();
    fireEvent.click(slot.getByRole("button", { name: "Save" }));

    await waitFor(() => {
      expect(savedContent(slot)).toBeDefined();
    });
    expect(savedContent(slot)).toContain(
      "```gherkin\n@functional @draft\nScenario: 02-a-second-thing-holds — a second thing holds\n  Given a starting state\n```",
    );
    expect(savedContent(slot)).toContain("## Trailing prose");
  });

  it("retires an entry with a reason instead of deleting it", async () => {
    const slot = render({});
    await openEditor(slot);

    fireEvent.click(
      slot.getByRole("button", { name: "Retire entry 01-first-thing" }),
    );
    fireEvent.change(slot.getByRole("textbox", { name: "Retirement reason" }), {
      target: { value: "the successor covers it" },
    });
    fireEvent.click(slot.getByRole("button", { name: "Retire entry" }));
    fireEvent.click(slot.getByRole("button", { name: "Save" }));

    await waitFor(() => {
      expect(savedContent(slot)).toBeDefined();
    });
    expect(savedContent(slot)).toContain(
      "Scenario: ~~01-first-thing~~ — ~~the first thing holds~~",
    );
    expect(savedContent(slot)).toContain("  Retired: the successor covers it");
    expect(savedContent(slot)).not.toContain("  Given a starting state");
  });

  it("offers an overwrite when the file changed on disk", async () => {
    const slot = render({
      save: async () => ({
        outcome: "conflict" as const,
        currentSha256: "sha-disk",
        content: "the agent's version",
      }),
    });
    await openEditor(slot);
    fireEvent.click(slot.getByRole("button", { name: "Edit raw markdown" }));
    fireEvent.change(slot.getByRole("textbox"), {
      target: { value: "mine" },
    });
    fireEvent.click(slot.getByRole("button", { name: "Save" }));

    await waitFor(() => {
      expect(slot.queryByRole("button", { name: "Overwrite" })).not.toBeNull();
    });
    expect(
      slot.getByText("This file changed on disk since you opened it."),
    ).toBeTruthy();

    fireEvent.click(slot.getByRole("button", { name: "Overwrite" }));
    await waitFor(() => {
      expect(
        slot.inspection.rpcCalls.filter((call) => call.method === "save"),
      ).toHaveLength(2);
    });
    expect(slot.inspection.rpcCalls.at(-1)).toEqual({
      method: "save",
      input: {
        threadId: THREAD_ID,
        environmentId: "env-1",
        path: FILE_PATH,
        content: "mine",
        expectedSha256: "sha-disk",
      },
    });
  });

  it("saves on Cmd+S from a field inside a structured entry", async () => {
    const slot = render({});
    await openEditor(slot);
    fireEvent.click(
      slot.getByRole("button", { name: "Edit entry 01-first-thing" }),
    );
    const statement = slot.getByRole("textbox", { name: "Statement" });
    fireEvent.change(statement, {
      target: { value: "a keyboard-saved statement" },
    });
    fireEvent.click(slot.getByRole("button", { name: "Save entry" }));
    fireEvent.keyDown(slot.getByRole("button", { name: "+ Add entry" }), {
      key: "s",
      metaKey: true,
    });

    await waitFor(() => {
      expect(savedContent(slot)).toContain("a keyboard-saved statement");
    });
    expect(
      slot.inspection.rpcCalls.some(
        (call) =>
          call.method === "save" &&
          (call.input as { expectedSha256?: string }).expectedSha256 === "sha-1",
      ),
    ).toBe(true);
  });

  it("reloads when its thread's events advance", async () => {
    const slot = render({});
    await openEditor(slot);
    const listCalls = () =>
      slot.inspection.rpcCalls.filter((call) => call.method === "list").length;
    const before = listCalls();

    await slot.behavior.emitRealtime("requirements-inline", {
      threadId: "thr-other",
    });
    expect(listCalls()).toBe(before);

    await slot.behavior.emitRealtime("requirements-inline", {
      threadId: THREAD_ID,
    });
    await waitFor(() => {
      expect(listCalls()).toBe(before + 1);
    });
  });
});
