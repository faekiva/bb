// @vitest-environment jsdom
import { cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { afterEach, describe, expect, it } from "vitest";
import { inboxRpcContract } from "../src/rpc.js";
import { heldForCleanup } from "../src/ui/sweep-list.js";
import type {
  HeldThread,
  InboxEvent,
  InboxItem,
  InboxThread,
  ShelfResurfacing,
} from "../src/ui/types.js";
import { AT, event, item, thread } from "./inbox-fixtures.js";

const app = await loadPluginApp(() => import("../app.js"));
const navPanel = app.navPanels[0];

if (navPanel === undefined) throw new Error("app registers no inbox panel");

interface Pressed {
  threadId: string;
  action: string;
}

function heldThread(overrides: Partial<HeldThread> = {}): HeldThread {
  return {
    threadId: "thr-unpushed",
    title: "Retry the upload",
    code: "unpushed-commits",
    detail: "Commits that never left the machine: fix: retry the upload",
    reason:
      "The retry fix is committed only on this machine and exists nowhere else.",
    at: AT,
    ...overrides,
  };
}

function resurfacing(overrides: Partial<ShelfResurfacing> = {}): ShelfResurfacing {
  return {
    threadId: "thr-shelved",
    title: "Parked work",
    shelvedAt: AT,
    ask: {
      text: "still want this?",
      actions: [
        {
          action: "keep-shelved",
          label: "Keep shelved",
          hint: "Leave it parked.",
        },
        { action: "unshelve", label: "Unshelve", hint: "Put it back." },
        { action: "archive", label: "Archive", hint: "Archive it." },
      ],
    },
    ...overrides,
  };
}

interface Data {
  items?: readonly InboxItem[];
  threads?: readonly InboxThread[];
  events?: readonly InboxEvent[];
  held?: HeldThread[];
  resurfacing?: ShelfResurfacing[];
}

function render(data: Data, subPath = "") {
  const pressed: Pressed[] = [];
  const slot = renderSlot(
    navPanel!,
    { subPath },
    {
      experimental_rpcContract: inboxRpcContract,
      rpc: {
        items_list: () => ({ items: data.items ?? [] }),
        threads_list: () => ({ threads: data.threads ?? [] }),
        changelog_list: () => ({ events: data.events ?? [] }),
        answers_pending: () => ({ answers: [] }),
        find_destinations: () => ({ destinations: [] }),
        prs_list: () => ({ pullRequests: [], problems: [], checkedAt: AT }),
        sweep_state: () => ({
          ranAt: AT,
          held: data.held ?? [],
          resurfacing: data.resurfacing ?? [],
        }),
        thread_press: (input: unknown) => {
          const pressed = input as Pressed;
          return {
            threadId: pressed.threadId,
            action: pressed.action,
            archivedThreadIds: [],
            unarchivedThreadIds: [],
            nudged: pressed.action === "nudge",
            shelved: false,
            unshelved: pressed.action === "unshelve",
          };
        },
      },
      context: { threadId: null },
    },
  );
  return { slot, pressed };
}

afterEach(() => {
  cleanup();
});

describe("given the threads the daily check would not archive", () => {
  it("then the pane lists only the ones the Inbox does not already show", () => {
    const shown = heldForCleanup([
      heldThread({ threadId: "a", code: "running" }),
      heldThread({ threadId: "b", code: "failed-turn" }),
      heldThread({ threadId: "c", code: "open-items" }),
      heldThread({ threadId: "d", code: "open-pull-request" }),
      heldThread({ threadId: "e", code: "open-descendants" }),
      heldThread({ threadId: "f", code: "unpushed-commits" }),
      heldThread({ threadId: "g", code: "uncommitted-work" }),
      heldThread({ threadId: "h", code: "not-extracted" }),
      heldThread({ threadId: "i", code: "empty-last-reply" }),
      heldThread({ threadId: "j", code: "pending-interaction" }),
      heldThread({ threadId: "k", code: "workspace-unreadable" }),
    ]);

    expect(shown.map((entry) => entry.threadId)).toEqual([
      "e",
      "f",
      "g",
      "h",
      "i",
      "j",
      "k",
    ]);
  });
});

describe("given threads the daily check would not archive", () => {
  it("then each names what would be lost and offers Archive", async () => {
    const { slot } = render({ held: [heldThread()] });

    const section = await slot.findByRole("region", { name: "Held back" });
    expect(
      within(section).getByText(
        "The retry fix is committed only on this machine and exists nowhere else.",
      ),
    ).toBeTruthy();
    expect(within(section).getByText("Retry the upload")).toBeTruthy();

    const press = within(section).getByRole("button", {
      name: /^Archive/u,
    });
    press.click();

    await waitFor(() => {
      expect(slot.inspection.rpcCalls).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            method: "thread_press",
            input: { threadId: "thr-unpushed", action: "archive" },
          }),
        ]),
      );
    });
    slot.unmount();
  });

  it("then a thread holding an open offer also shows Nudge", async () => {
    const { slot } = render({
      items: [
        item({
          id: "i-offer",
          threadId: "thr-offer",
          kind: "offer",
          text: "I can also tidy the docs.",
        }),
      ],
      held: [
        heldThread({
          threadId: "thr-offer",
          title: "Docs offer",
          code: "open-descendants",
          detail: 'Its child thread "Docs child" is still open.',
          reason: "Its child thread still holds an unanswered offer.",
        }),
      ],
    });

    const held = await slot.findByRole("region", { name: "Held back" });
    const nudge = within(held).getByRole("button", { name: /^Nudge/u });
    nudge.click();

    await waitFor(() => {
      expect(slot.inspection.rpcCalls).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            method: "thread_press",
            input: { threadId: "thr-offer", action: "nudge" },
          }),
        ]),
      );
    });
    slot.unmount();
  });
});

describe("given a held thread the model described", () => {
  it("then the card says the reason once and labels the condition instead of the raw detail", async () => {
    const entry = heldThread();
    const { slot } = render({ held: [entry] });

    const section = await slot.findByRole("region", { name: "Held back" });
    expect(within(section).getByText(entry.reason)).toBeTruthy();
    expect(within(section).getByText("unpushed commits")).toBeTruthy();
    expect(within(section).queryByText(entry.detail)).toBeNull();
    slot.unmount();
  });

  it("then a thread nothing was read from renders its one honest line once", async () => {
    const sentence = "Nothing read from it says it is finished.";
    const { slot } = render({
      held: [
        heldThread({
          threadId: "thr-unread",
          title: "Retry the upload",
          code: "not-extracted",
          detail: sentence,
          reason: sentence,
        }),
      ],
    });

    const section = await slot.findByRole("region", { name: "Held back" });
    expect(within(section).getAllByText(sentence)).toHaveLength(1);
    expect(within(section).getByText("reply not read yet")).toBeTruthy();
    slot.unmount();
  });

  it("then the conditions that risk work read first", async () => {
    const { slot } = render({
      held: [
        heldThread({
          threadId: "a",
          title: "Read nothing",
          code: "not-extracted",
        }),
        heldThread({
          threadId: "b",
          title: "Child open",
          code: "open-descendants",
        }),
        heldThread({
          threadId: "c",
          title: "Work in a worktree",
          code: "uncommitted-work",
        }),
      ],
    });

    const section = await slot.findByRole("region", { name: "Held back" });
    expect(
      [...section.querySelectorAll("[data-held-code]")].map((node) =>
        node.getAttribute("data-held-code"),
      ),
    ).toEqual(["uncommitted-work", "open-descendants", "not-extracted"]);
    slot.unmount();
  });
});

describe("given many held threads", () => {
  it("then the section leads with the count and opens on demand", async () => {
    const held = Array.from({ length: 6 }, (_, index) =>
      heldThread({
        threadId: `thr-${String(index)}`,
        title: `Thread ${String(index)}`,
      }),
    );
    const { slot } = render({ held });

    const section = await slot.findByRole("region", { name: "Held back" });
    expect(within(section).queryByText("Thread 0")).toBeNull();

    fireEvent.click(within(section).getByRole("button", { name: "Show 6" }));
    expect(within(section).getByText("Thread 0")).toBeTruthy();

    fireEvent.click(within(section).getByRole("button", { name: "Hide" }));
    expect(within(section).queryByText("Thread 0")).toBeNull();
    slot.unmount();
  });
});

describe("given held threads beside actionable items", () => {
  it("then the held section follows the kinds and precedes where threads stand, in both filters", async () => {
    for (const filter of ["needs-me", "everything"] as const) {
      const { slot } = render({
        threads: [
          thread("thr-ask", "Pick a database"),
          thread("thr-held-thread", "Retry the upload"),
        ],
        items: [
          item({
            id: "i-ask",
            threadId: "thr-ask",
            kind: "ask",
            text: "Which database?",
            blocking: true,
          }),
          item({
            id: "i-status",
            threadId: "thr-ask",
            kind: "status",
            text: "Waiting on you.",
          }),
        ],
        held: [
          heldThread({ threadId: "thr-held-thread", title: "Retry the upload" }),
        ],
      });
      await slot.findByRole("region", { name: "Held back" });
      if (filter === "everything") {
        fireEvent.click(
          await slot.findByRole("button", { name: /^Everything/u }),
        );
      }

      const order = [...slot.container.querySelectorAll("section")].map(
        (node) => node.getAttribute("aria-label"),
      );
      expect(order.indexOf("Asks")).toBeLessThan(order.indexOf("Held back"));
      expect(order.indexOf("Held back")).toBeLessThan(
        order.indexOf("Where threads stand"),
      );
      slot.unmount();
    }
  });
});

describe("given a shelved thread", () => {
  it("then the Shelved tab offers Unshelve and nothing presses by itself", async () => {
    const { slot } = render(
      {
        threads: [thread("thr-shelved", "Parked work", null, true)],
        items: [
          item({
            id: "i-parked",
            threadId: "thr-shelved",
            kind: "ask",
            text: "Should this keep going?",
          }),
        ],
      },
      "",
    );

    const shelled = await slot.findByRole("tab", { name: "Shelved" });
    fireEvent.mouseDown(shelled, { button: 0 });

    const unshelve = await slot.findByRole("button", { name: /^Unshelve/u });
    expect(
      slot.inspection.rpcCalls.filter(
        (call) => call.method === "thread_press",
      ),
    ).toEqual([]);
    unshelve.click();

    await waitFor(() => {
      expect(slot.inspection.rpcCalls).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            method: "thread_press",
            input: { threadId: "thr-shelved", action: "unshelve" },
          }),
        ]),
      );
    });
    slot.unmount();
  });

  it("then on Tuesday it comes back as still want this? with three presses", async () => {
    const { slot } = render({ resurfacing: [resurfacing()] });

    const section = await slot.findByRole("region", {
      name: "Shelved threads asking",
    });
    expect(
      within(section).getByText("Parked work: still want this?"),
    ).toBeTruthy();
    for (const label of ["Keep shelved", "Unshelve", "Archive"]) {
      expect(
        within(section).getByRole("button", { name: new RegExp(`^${label}`, "u") }),
      ).toBeTruthy();
    }

    within(section).getByRole("button", { name: /^Keep shelved/u }).click();
    await waitFor(() => {
      expect(slot.inspection.rpcCalls).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            method: "thread_press",
            input: { threadId: "thr-shelved", action: "keep-shelved" },
          }),
        ]),
      );
    });
    slot.unmount();
  });
});

describe("given the changelog", () => {
  it("then an archived thread's entry offers Unarchive", async () => {
    const { slot } = render({
      threads: [thread("thr-safe", "Migration finished")],
      events: [
        event({
          id: "e-archived",
          threadId: "thr-safe",
          kind: "thread-archived",
          reason: "thread archived",
        }),
      ],
    });

    const tab = await slot.findByRole("tab", { name: "Changelog" });
    fireEvent.mouseDown(tab, { button: 0 });

    const unarchive = await slot.findByRole("button", { name: /^Unarchive/u });
    unarchive.click();

    await waitFor(() => {
      expect(slot.inspection.rpcCalls).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            method: "thread_press",
            input: { threadId: "thr-safe", action: "unarchive" },
          }),
        ]),
      );
    });
    slot.unmount();
  });
});
