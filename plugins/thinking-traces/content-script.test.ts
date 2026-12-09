// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mountThinkingTraceSync } from "./content-script.js";
import { setOpenMode } from "./mode.js";

let disposers: Array<() => void> = [];
let resync: (() => void) | null = null;

beforeEach(() => {
  document.body.innerHTML = "";
  resync = null;
  setOpenMode(true);
});

afterEach(() => {
  for (const dispose of disposers) dispose();
  disposers = [];
});

function row(rowId: string, expanded: boolean): HTMLButtonElement {
  const container = document.createElement("div");
  container.setAttribute("data-timeline-row-id", rowId);
  const toggle = document.createElement("button");
  toggle.setAttribute("aria-expanded", String(expanded));
  toggle.addEventListener("click", () => {
    toggle.setAttribute(
      "aria-expanded",
      String(toggle.getAttribute("aria-expanded") !== "true"),
    );
  });
  container.append(toggle);
  document.body.append(container);
  return toggle;
}

function mount(): void {
  disposers.push(
    mountThinkingTraceSync({
      schedule: (callback) => {
        callback();
        return () => undefined;
      },
      observe: (callback) => {
        resync = callback;
        return () => undefined;
      },
    }),
  );
}

function userClick(element: HTMLElement): void {
  element.dispatchEvent(new MouseEvent("click", { bubbles: true }));
}

describe("thinking trace sync", () => {
  it("opens finished thinking rows and leaves every other row alone", () => {
    const thinking = row("thr_1:op:reasoning:key", false);
    const command = row("thr_1:cmd_1", false);

    mount();

    expect(thinking.getAttribute("aria-expanded")).toBe("true");
    expect(command.getAttribute("aria-expanded")).toBe("false");
  });

  it("folds thinking rows when the mode is folded", () => {
    setOpenMode(false);
    const thinking = row("thr_1:op:reasoning:key", true);

    mount();

    expect(thinking.getAttribute("aria-expanded")).toBe("false");
  });

  it("re-applies the mode to every row when the mode flips", () => {
    const thinking = row("thr_1:op:reasoning:key", false);
    mount();

    setOpenMode(false);
    expect(thinking.getAttribute("aria-expanded")).toBe("false");

    setOpenMode(true);
    expect(thinking.getAttribute("aria-expanded")).toBe("true");
  });

  it("leaves a row the user toggled by hand until the mode flips", () => {
    const thinking = row("thr_1:op:reasoning:key", false);
    mount();
    expect(thinking.getAttribute("aria-expanded")).toBe("true");

    userClick(thinking);
    expect(thinking.getAttribute("aria-expanded")).toBe("false");

    resync?.();
    expect(thinking.getAttribute("aria-expanded")).toBe("false");

    setOpenMode(false);
    setOpenMode(true);
    expect(thinking.getAttribute("aria-expanded")).toBe("true");
  });

  it("opens a thinking row that appears while the timeline streams", () => {
    mount();
    const late = row("thr_1:op:reasoning:late", false);

    resync?.();

    expect(late.getAttribute("aria-expanded")).toBe("true");
  });
});
