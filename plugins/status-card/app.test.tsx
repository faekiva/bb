// @vitest-environment jsdom
import { cleanup } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Shell } from "@get-bb/plugin";
import { addedTo, loadPluginApp, renderSlot } from "@get-bb/plugin/testing/app";

let app: Awaited<ReturnType<typeof loadPluginApp>>;

beforeEach(async () => {
  app = await loadPluginApp(() => import("./app"));
});

afterEach(cleanup);

const COMPLETE =
  "Change: Reload swaps in a hidden page\nGoal: No white flashes\nVerified: No. Only tested locally";

function render(
  code: string,
  status: "streaming" | "closed" | "unclosed" = "closed",
) {
  return renderSlot(addedTo(app, Shell, "codeFenceRenderer")[0]!, {
    code,
    language: "status-card",
    status,
    index: 0,
    message: {
      id: "msg_1",
      threadId: "thr_1",
      turnId: "turn_1",
      projectId: "proj_1",
    },
    Original: () => <pre data-testid="original">{code}</pre>,
  });
}

describe("status-card fence", () => {
  it("shows the change, the goal, the verdict and the evidence", () => {
    const slot = render(COMPLETE);

    expect(slot.getByLabelText("Status card")).toBeTruthy();
    expect(slot.getByText("Reload swaps in a hidden page")).toBeTruthy();
    expect(slot.getByText("No white flashes")).toBeTruthy();
    expect(slot.getByText("No")).toBeTruthy();
    expect(slot.getByText("Only tested locally")).toBeTruthy();
    expect(slot.queryByTestId("original")).toBeNull();
  });

  it("fills the card in while the reply streams, without a verdict yet", () => {
    const slot = render("Change: Reload swaps in", "streaming");

    expect(slot.getByText("Reload swaps in")).toBeTruthy();
    expect(slot.queryByText("Yes")).toBeNull();
    expect(slot.queryByText("No")).toBeNull();
  });

  it.each(["closed", "unclosed"] as const)(
    "keeps the text readable when a %s block is not a card",
    (status) => {
      const slot = render("Change: only this", status);

      expect(slot.getByTestId("original")).toBeTruthy();
      expect(slot.queryByLabelText("Status card")).toBeNull();
    },
  );
});
