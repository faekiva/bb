// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  getOpenMode,
  setModeWriter,
  setOpenMode,
  setOpenModeAndSave,
  subscribeOpenMode,
  toggleOpenMode,
} from "./mode.js";

beforeEach(() => {
  setModeWriter(null);
  setOpenMode(true);
  localStorage.clear();
});

describe("thinking trace mode", () => {
  it("starts open and caches the folded choice for the next window", () => {
    setOpenModeAndSave(false);

    expect(getOpenMode()).toBe(false);
    expect(localStorage.getItem("thinking-traces:mode")).toBe("folded");
  });

  it("toggles the mode and tells every listener", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeOpenMode(listener);

    toggleOpenMode();

    expect(getOpenMode()).toBe(false);
    expect(listener).toHaveBeenCalledWith(false);

    unsubscribe();
    toggleOpenMode();
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("saves the mode only once a writer is registered", () => {
    const writer = vi.fn();
    setModeWriter(writer);

    setOpenModeAndSave(false);
    setOpenModeAndSave(false);

    expect(writer).toHaveBeenCalledTimes(1);
    expect(writer).toHaveBeenCalledWith(false);
  });
});
