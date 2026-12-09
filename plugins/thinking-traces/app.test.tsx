// @vitest-environment jsdom
import { loadPluginApp } from "@get-bb/plugin-sdk/testing/app";
import { beforeEach, describe, expect, it } from "vitest";
import { getOpenMode, setOpenMode } from "./mode.js";

const app = await loadPluginApp(() => import("./app"));

beforeEach(() => {
  setOpenMode(true);
});

describe("thinking traces app", () => {
  it("binds Ctrl+T to the show or fold command", () => {
    const command = app.commands.find((entry) => entry.id === "toggle");

    expect(command?.title).toBe("Thinking traces: show open or fold");
    expect(command?.defaultShortcut).toMatchObject({
      key: "t",
      control: true,
    });
  });

  it("folds every thinking trace when the command runs", () => {
    const command = app.commands.find((entry) => entry.id === "toggle");
    if (command === undefined) throw new Error("toggle command is missing");

    void command.run({} as Parameters<typeof command.run>[0]);

    expect(getOpenMode()).toBe(false);
  });

  it("offers the same switch in the thread menu", () => {
    const action = app.threadActions.find((entry) => entry.id === "toggle");
    if (action === undefined) throw new Error("thread action is missing");
    const itemFor = (open: boolean) =>
      action.item({
        data: { open, toggle: () => undefined },
      } as Parameters<typeof action.item>[0]);

    expect(action.title).toBe("Thinking traces: show open or fold");
    expect(itemFor(true)?.label).toBe("Fold thinking traces");
    expect(itemFor(false)?.label).toBe("Show thinking traces open");
  });

  it("mounts one content script that keeps rows in step with the mode", () => {
    expect(app.contentScripts.map((script) => script.id)).toEqual([
      "thinking-traces",
    ]);
  });
});
