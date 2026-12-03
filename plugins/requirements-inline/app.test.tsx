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
const FILE_CONTENT = "# Requirements\n\n- one\n";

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

async function openEditor(slot: ReturnType<typeof render>) {
  await waitFor(() => {
    expect(slot.queryByText("Requirements")).not.toBeNull();
  });
  fireEvent.click(slot.getByRole("button", { name: "Expand requirements" }));
  await waitFor(() => {
    expect(slot.queryByRole("textbox")).not.toBeNull();
  });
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

  it("shows the touched file and its content in the editor", async () => {
    const slot = render({});
    await openEditor(slot);
    expect(
      slot.getByRole("textbox", { name: `Edit ${FILE_PATH}` }),
    ).toHaveProperty("value", FILE_CONTENT);
    expect(slot.getAllByText(FILE_PATH).length).toBeGreaterThan(0);
  });

  it("labels a file the agent only touched through a command", async () => {
    const slot = render({ files: [requirementsFile({ touch: "touched" })] });
    await openEditor(slot);
    expect(slot.getByText("Touched in this thread")).toBeTruthy();
  });

  it("marks an edit unsaved and saves it against the opened version", async () => {
    const slot = render({});
    await openEditor(slot);
    fireEvent.change(slot.getByRole("textbox"), {
      target: { value: "# Requirements\n\n- one\n- two\n" },
    });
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
        content: "# Requirements\n\n- one\n- two\n",
        expectedSha256: "sha-1",
      },
    });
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
