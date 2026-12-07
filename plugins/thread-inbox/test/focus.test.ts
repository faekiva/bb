import { describe, expect, it } from "vitest";
import { createFocusRegistry } from "../src/focus.js";
import {
  DEFAULT_FOCUSED_MODEL,
  DEFAULT_UNFOCUSED_MODEL,
  readExtractionModels,
  settingsDescriptors,
} from "../src/settings.js";

describe("given two connected windows showing two threads", () => {
  it("then both threads count as focused until a window leaves", () => {
    const focus = createFocusRegistry();
    focus.report({ windowId: "win-1", threadId: "thr-1" });
    focus.report({ windowId: "win-2", threadId: "thr-2" });

    expect(focus.isFocused("thr-1")).toBe(true);
    expect(focus.isFocused("thr-2")).toBe(true);
    expect(focus.focusedThreadIds()).toEqual(["thr-1", "thr-2"]);

    focus.report({ windowId: "win-2", threadId: null });

    expect(focus.isFocused("thr-2")).toBe(false);
    expect(focus.focusedThreadIds()).toEqual(["thr-1"]);
  });

  it("then a window that moves on only reports the thread it shows now", () => {
    const focus = createFocusRegistry();
    focus.report({ windowId: "win-1", threadId: "thr-1" });
    focus.report({ windowId: "win-1", threadId: "thr-2" });

    expect(focus.isFocused("thr-1")).toBe(false);
    expect(focus.focusedThreadIds()).toEqual(["thr-2"]);
  });

  it("then two windows on one thread count once", () => {
    const focus = createFocusRegistry();
    focus.report({ windowId: "win-1", threadId: "thr-1" });
    focus.report({ windowId: "win-2", threadId: "thr-1" });

    expect(focus.focusedThreadIds()).toEqual(["thr-1"]);
    focus.report({ windowId: "win-1", threadId: null });
    expect(focus.isFocused("thr-1")).toBe(true);
  });
});

describe("given the plugin settings at their defaults", () => {
  it("then the focused and unfocused models are the two required ids", async () => {
    expect(settingsDescriptors.focusedModel.default).toBe(
      "neuralwatt/nw-flash",
    );
    expect(settingsDescriptors.unfocusedModel.default).toBe(
      "neuralwatt/nw-flash-flex",
    );

    const models = await readExtractionModels({
      get: async () => ({
        focusedModel: DEFAULT_FOCUSED_MODEL,
        unfocusedModel: DEFAULT_UNFOCUSED_MODEL,
      }),
    });

    expect(models).toEqual({
      focused: "neuralwatt/nw-flash",
      unfocused: "neuralwatt/nw-flash-flex",
    });
  });

  it("then a saved model applies to the next extraction without a reload", async () => {
    let stored = {
      focusedModel: DEFAULT_FOCUSED_MODEL,
      unfocusedModel: DEFAULT_UNFOCUSED_MODEL,
    };
    const settings = { get: async () => stored };

    expect((await readExtractionModels(settings)).focused).toBe(
      DEFAULT_FOCUSED_MODEL,
    );

    stored = { focusedModel: "other/fast", unfocusedModel: "other/flex" };

    expect(await readExtractionModels(settings)).toEqual({
      focused: "other/fast",
      unfocused: "other/flex",
    });
  });
});
