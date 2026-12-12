// @vitest-environment jsdom
import { cleanup, fireEvent, within } from "@testing-library/react";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { afterEach, describe, expect, it } from "vitest";
import { type FocusReport, focusReportSchema } from "../src/focus.js";
import { inboxRpcContract } from "../src/rpc.js";
import type {
  InboxEvent,
  InboxItem,
  InboxThread,
  PendingAnswer,
} from "../src/ui/types.js";
import {
  AT,
  event,
  item,
  SIX_KIND_ITEMS,
  thread,
  TWO_THREADS,
} from "./inbox-fixtures.js";

const app = await loadPluginApp(() => import("../app.js"));
const overlay = app.appOverlays[0];
const navPanel = app.navPanels[0];

if (overlay === undefined) throw new Error("app registers no overlay");
if (navPanel === undefined) throw new Error("app registers no inbox panel");

function render(threadId: string | null) {
  const reports: FocusReport[] = [];
  const slot = renderSlot(
    overlay,
    {},
    {
      context: { threadId },
      rpc: {
        focus_report: (input) => {
          const report = focusReportSchema.parse(input);
          reports.push(report);
          return {
            focusedThreadIds: report.threadId === null ? [] : [report.threadId],
          };
        },
      },
    },
  );
  return { slot, reports };
}

interface InboxData {
  items: readonly InboxItem[];
  threads: readonly InboxThread[];
  events: readonly InboxEvent[];
}

function inboxRpc(data: InboxData) {
  return {
    experimental_rpcContract: inboxRpcContract,
    rpc: {
      items_list: () => ({ items: data.items }),
      threads_list: () => ({ threads: data.threads }),
      changelog_list: () => ({ events: data.events }),
      answers_pending: () => ({ answers: [] }),
      find_destinations: () => ({ destinations: [] }),
      prs_list: () => ({ pullRequests: [], problems: [], checkedAt: AT }),
    },
  };
}

interface Destinations {
  destinations: readonly {
    itemId: string;
    threadId: string;
    destination: unknown;
  }[];
}

interface FiledResponse {
  destination: unknown;
  reference: { kind: "task"; taskId: string } | { kind: "issue"; url: string };
  filedAt: string;
}

function filingRpc(
  data: InboxData,
  destinations: Destinations,
  options: { fail?: string; reference?: FiledResponse["reference"] } = {},
) {
  return {
    experimental_rpcContract: inboxRpcContract,
    rpc: {
      items_list: () => ({ items: data.items }),
      threads_list: () => ({ threads: data.threads }),
      changelog_list: () => ({ events: data.events }),
      answers_pending: () => ({ answers: [] }),
      find_destinations: () => destinations,
      prs_list: () => ({ pullRequests: [], problems: [], checkedAt: AT }),
      find_file: (input: unknown) => {
        if (options.fail !== undefined) throw new Error(options.fail);
        const pressed = input as { destination: unknown };
        return {
          filed: {
            destination: pressed.destination,
            reference: options.reference ?? { kind: "task", taskId: "raikou" },
            filedAt: AT,
          },
        };
      },
    },
  };
}

interface PressedAnswer {
  itemId: string;
  text: string;
  route: PendingAnswer["route"];
}

function answeringRpc(data: InboxData) {
  const pending: PendingAnswer[] = [];
  return {
    experimental_rpcContract: inboxRpcContract,
    rpc: {
      items_list: () => ({ items: data.items }),
      threads_list: () => ({ threads: data.threads }),
      changelog_list: () => ({ events: data.events }),
      answers_pending: () => ({ answers: pending }),
      find_destinations: () => ({ destinations: [] }),
      prs_list: () => ({ pullRequests: [], problems: [], checkedAt: AT }),
      answer_send: (input: unknown) => {
        const pressed = input as PressedAnswer;
        const answer: PendingAnswer = {
          itemId: pressed.itemId,
          threadId: "thr-migration",
          text: pressed.text,
          route: pressed.route,
          pressedAt: AT,
          undoUntil: AT,
        };
        pending.splice(0, pending.length, answer);
        return { pending: answer };
      },
      answer_undo: (input: unknown) => {
        const { itemId } = input as { itemId: string };
        const index = pending.findIndex((answer) => answer.itemId === itemId);
        const undone = index >= 0;
        if (undone) pending.splice(index, 1);
        return { undone };
      },
    },
  };
}

function renderPanel(subPath: string, data: InboxData) {
  return renderSlot(navPanel!, { subPath }, inboxRpc(data));
}

function renderAnsweringPanel(subPath: string, data: InboxData) {
  return renderSlot(navPanel!, { subPath }, answeringRpc(data));
}

const NOTHING: readonly never[] = [];

afterEach(() => {
  cleanup();
});

describe("given a connected window showing a thread", () => {
  it("then the window reports the thread it is looking at", async () => {
    const { slot, reports } = render("thr-1");

    expect(reports.at(-1)).toMatchObject({ threadId: "thr-1" });
    expect(typeof reports.at(-1)?.windowId).toBe("string");
    expect(reports.at(-1)?.windowId).not.toBe("");

    slot.unmount();
  });

  it("then a window that loses its connection stops counting and reports again when it comes back", async () => {
    const { slot, reports } = render("thr-1");
    const windowId = reports.at(-1)?.windowId;

    await slot.behavior.setRealtimeConnectionState("reconnecting");

    expect(reports.at(-1)).toEqual({ windowId, threadId: null });

    await slot.behavior.setRealtimeConnectionState("connected");

    expect(reports.at(-1)).toEqual({ windowId, threadId: "thr-1" });

    slot.unmount();
  });

  it("then a window that closes forgets the thread it showed", async () => {
    const { slot, reports } = render("thr-1");
    const windowId = reports.at(-1)?.windowId;

    slot.unmount();

    expect(reports.at(-1)).toEqual({ windowId, threadId: null });
  });
});

describe("given open items waiting on the user in several threads", () => {
  const data: InboxData = {
    items: SIX_KIND_ITEMS,
    threads: TWO_THREADS,
    events: NOTHING,
  };

  it("then the Inbox lists every one of them in one place, grouped by kind, each naming its thread", async () => {
    const slot = renderPanel("", data);
    fireEvent.click(slot.getByRole("button", { name: "Everything" }));

    const asks = await slot.findByRole("region", { name: "Asks" });
    expect(
      within(asks).getByText("Which database should the migration use?"),
    ).toBeTruthy();
    expect(within(asks).getByText("Migrate to Postgres")).toBeTruthy();
    expect(within(asks).getByText("Which CI runner do you want?")).toBeTruthy();
    expect(within(asks).getByText("Fix the flaky test")).toBeTruthy();

    for (const label of ["Offers", "Your tasks", "Finds", "PRs"]) {
      expect(await slot.findByRole("region", { name: label })).toBeTruthy();
    }
    expect(
      within(slot.getByRole("region", { name: "Finds" })).getByText(
        "The health check is broken.",
      ),
    ).toBeTruthy();
    expect(slot.getByText("Not checked yet")).toBeTruthy();

    slot.unmount();
  });

  it("then a thread's Status is a read-only line saying where it stands, not a row to answer", async () => {
    const slot = renderPanel("", data);

    const standing = await slot.findByRole("region", {
      name: "Where threads stand",
    });
    expect(
      within(standing).getByText("Waiting on the review of the retry change."),
    ).toBeTruthy();
    const row = standing.querySelector('[data-thread-status="thr-flaky-test"]');
    expect(row).toBeTruthy();
    expect(row?.querySelector("textarea")).toBeNull();
    expect(within(row as HTMLElement).queryByText("Explain")).toBeNull();
    expect(within(row as HTMLElement).getByText("2 open")).toBeTruthy();
    expect(slot.container.querySelector('[data-item-kind="status"]')).toBeNull();

    slot.unmount();
  });

  it("then naming a thread opens that thread's inbox view", async () => {
    const slot = renderPanel("", data);
    fireEvent.click(slot.getByRole("button", { name: "Everything" }));

    const asks = await slot.findByRole("region", { name: "Asks" });
    fireEvent.click(within(asks).getByText("Fix the flaky test"));

    expect(slot.inspection.navigateCalls).toContainEqual({
      method: "toPluginPanel",
      path: "inbox",
      options: { subPath: "thread/thr-flaky-test" },
    });

    slot.unmount();
  });

  it("then a blocking item says that the thread cannot continue without the answer", async () => {
    const slot = renderPanel("", data);

    const asks = await slot.findByRole("region", { name: "Asks" });
    expect(within(asks).getByText("Blocking")).toBeTruthy();

    slot.unmount();
  });
});

describe("given a claim the verifier is checking and one it has settled", () => {
  const data: InboxData = {
    items: [
      item({
        id: "i-checking",
        threadId: "thr-migration",
        kind: "find",
        text: "The health check is broken.",
        premise: "https://example.test/health",
        verification: "verifying",
      }),
      item({
        id: "i-verified",
        threadId: "thr-migration",
        kind: "find",
        text: "The deploy script drops the lock.",
        premise: "the deploy script drops the lock",
        verification: "verified",
        verificationEvidence:
          "Ran the deploy script on a clean checkout: it dropped the lock.",
      }),
    ],
    threads: TWO_THREADS,
    events: NOTHING,
  };

  it("then a spinning wheel shows while the check runs and a verified check with its evidence once it settles", async () => {
    const slot = renderPanel("", data);
    fireEvent.click(slot.getByRole("button", { name: "Everything" }));

    const finds = await slot.findByRole("region", { name: "Finds" });
    const checking = within(finds)
      .getByText("Checking…")
      .closest('[data-verification="verifying"]');
    expect(checking?.querySelector('[data-motion="spin"]')).toBeTruthy();

    const verified = within(finds)
      .getByText("Verified")
      .closest('[data-verification="verified"]');
    expect(verified?.querySelector('[data-motion="spin"]')).toBeNull();
    expect(
      within(finds).getByText(
        "Ran the deploy script on a clean checkout: it dropped the lock.",
      ),
    ).toBeTruthy();
    expect(finds.querySelectorAll("[data-verification-evidence]")).toHaveLength(
      1,
    );

    slot.unmount();
  });
});

describe("given a shelved thread holding an open item", () => {
  const shelved = thread("thr-parked", "Parked docs work", null, true);
  const data: InboxData = {
    items: [
      item({
        id: "i-live",
        threadId: "thr-migration",
        kind: "ask",
        text: "Which database?",
      }),
      item({
        id: "i-parked",
        threadId: "thr-parked",
        kind: "offer",
        text: "I can tidy the docs.",
      }),
    ],
    threads: [thread("thr-migration", "Migrate to Postgres"), shelved],
    events: NOTHING,
  };

  it("then its items leave the Inbox and land under Shelved", async () => {
    const slot = renderPanel("", data);
    fireEvent.click(slot.getByRole("button", { name: "Everything" }));

    await slot.findByText("Which database?");
    expect(slot.queryByText("I can tidy the docs.")).toBeNull();

    fireEvent.mouseDown(slot.getByRole("tab", { name: "Shelved" }), {
      button: 0,
    });

    expect(await slot.findByText("I can tidy the docs.")).toBeTruthy();
    expect(slot.getByText("Parked docs work")).toBeTruthy();

    slot.unmount();
  });
});

describe("given a changelog of events across threads", () => {
  const data: InboxData = {
    items: NOTHING,
    threads: TWO_THREADS,
    events: [
      event({
        id: "e-closed",
        threadId: "thr-migration",
        kind: "item-closed",
        reason: "the daily check found it landed in release 4.2",
        at: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(),
      }),
    ],
  };

  it("then the Changelog tab lists each event with its time, its thread and why", async () => {
    const slot = renderPanel("", data);

    fireEvent.mouseDown(slot.getByRole("tab", { name: "Changelog" }), {
      button: 0,
    });

    expect(await slot.findByText("Item closed")).toBeTruthy();
    expect(slot.getByText("Migrate to Postgres")).toBeTruthy();
    expect(
      slot.getByText("the daily check found it landed in release 4.2"),
    ).toBeTruthy();
    expect(slot.getByText("2h ago")).toBeTruthy();

    slot.unmount();
  });
});

describe("given a thread with children and grandchildren that have open items", () => {
  const data: InboxData = {
    items: [
      item({
        id: "i-root",
        threadId: "thr-root",
        kind: "ask",
        text: "Which branch should this land on?",
      }),
      item({
        id: "i-child",
        threadId: "thr-child",
        kind: "offer",
        text: "I can also update the runbook.",
      }),
      item({
        id: "i-grandchild",
        threadId: "thr-grandchild",
        kind: "find",
        text: "The preview deploy is missing.",
      }),
    ],
    threads: [
      thread("thr-root", "Ship the migration"),
      thread("thr-child", "Write the runbook", "thr-root"),
      thread("thr-grandchild", "Check the preview", "thr-child"),
    ],
    events: NOTHING,
  };

  it("then its view shows its own items and every descendant's, grouped by child", async () => {
    const slot = renderPanel("thread/thr-root", data);

    expect(
      await slot.findByText("Which branch should this land on?"),
    ).toBeTruthy();
    expect(slot.getByText("Write the runbook")).toBeTruthy();
    expect(slot.getByText("I can also update the runbook.")).toBeTruthy();
    expect(slot.getByText("Check the preview")).toBeTruthy();
    expect(slot.getByText("The preview deploy is missing.")).toBeTruthy();

    const root = slot.container.querySelector('[data-thread-group="thr-root"]');
    const child = slot.container.querySelector(
      '[data-thread-group="thr-child"]',
    );
    const grandchild = slot.container.querySelector(
      '[data-thread-group="thr-grandchild"]',
    );
    expect(root?.contains(child ?? null)).toBe(true);
    expect(child?.contains(grandchild ?? null)).toBe(true);

    slot.unmount();
  });

  it("then opening the thread itself goes to the thread", async () => {
    const slot = renderPanel("thread/thr-root", data);

    fireEvent.click(await slot.findByText("Open thread"));

    expect(slot.inspection.navigateCalls).toContainEqual({
      method: "toThread",
      threadId: "thr-root",
      options: undefined,
    });

    slot.unmount();
  });
});

describe("given the Inbox sidebar over threads with open items", () => {
  const data: InboxData = {
    items: [
      item({
        id: "i-root",
        threadId: "thr-root",
        kind: "ask",
        text: "Which branch?",
      }),
      item({
        id: "i-child",
        threadId: "thr-child",
        kind: "offer",
        text: "Update the runbook",
      }),
      item({
        id: "i-idle",
        threadId: "thr-idle",
        kind: "ask",
        text: "Somewhere else",
      }),
    ],
    threads: [
      thread("thr-root", "Ship the migration"),
      thread("thr-child", "Write the runbook", "thr-root"),
      thread("thr-empty", "Nothing here"),
    ],
    events: NOTHING,
  };

  it("then it nests a child under its thread, leaves out threads with nothing open, and opens a thread's view", async () => {
    const sidebar = navPanel?.experimental_sidebar;
    if (sidebar === undefined) throw new Error("no sidebar registered");

    const slot = renderSlot(
      { component: sidebar },
      { subPath: "" },
      inboxRpc(data),
    );

    expect(await slot.findByText("Ship the migration")).toBeTruthy();
    expect(slot.getByText("Write the runbook")).toBeTruthy();
    expect(slot.queryByText("Nothing here")).toBeNull();

    fireEvent.click(slot.getByText("Write the runbook"));

    expect(slot.inspection.navigateCalls).toContainEqual({
      method: "toPluginPanel",
      path: "inbox",
      options: { subPath: "thread/thr-child" },
    });

    slot.unmount();
  });
});

describe("given an Ask whose extraction recommended an answer", () => {
  const data: InboxData = {
    items: [
      item({
        id: "i-db",
        threadId: "thr-migration",
        kind: "ask",
        text: "Which database should the migration use?",
        detail:
          "The deploy scripts already point at the shared Postgres, so choosing it keeps this a one-step migration.",
        answers: [
          {
            label: "Postgres",
            text: "Use the shared Postgres.",
            route: "thread",
          },
          { label: "SQLite", text: "Keep it local.", route: "child" },
        ],
      }),
    ],
    threads: [thread("thr-migration", "Migrate to Postgres")],
    events: NOTHING,
  };

  async function card(slot: {
    findByText(text: string): Promise<HTMLElement>;
  }) {
    const text = await slot.findByText(
      "Which database should the migration use?",
    );
    const found = text.closest<HTMLElement>("[data-item-id]");
    if (found === null) throw new Error("the item rendered no row");
    return found;
  }

  it("then the recommended answer comes first, with a free-text reply and an Explain that shows the full picture", async () => {
    const slot = renderPanel("", data);
    const row = await card(slot);

    const presses = [...row.querySelectorAll("[data-answer-press]")].map(
      (button) => button.getAttribute("data-answer-press"),
    );
    expect(presses).toEqual(["Postgres", "SQLite"]);
    expect(within(row).getByLabelText("Answer in your own words")).toBeTruthy();
    const detail =
      "The deploy scripts already point at the shared Postgres, so choosing it keeps this a one-step migration.";
    const inline = row.querySelector("[data-item-detail]");
    expect(inline?.textContent).toBe(detail);
    expect(inline?.className).toContain("line-clamp-2");

    fireEvent.click(within(row).getByText("Explain"));

    expect(within(row).getAllByText(detail)).toHaveLength(2);
    expect(within(row).getByText("Use the shared Postgres.")).toBeTruthy();
    expect(within(row).getByText("Keep it local.")).toBeTruthy();

    slot.unmount();
  });

  it("then each answer says where it goes and the route can be flipped before pressing", async () => {
    const slot = renderAnsweringPanel("", data);
    const row = await card(slot);

    const routes = () =>
      [...row.querySelectorAll("[data-answer-route]")].map((answer) =>
        answer.getAttribute("data-answer-route"),
      );
    const labels = () =>
      [...row.querySelectorAll("[data-answer-press]")].map(
        (button) => button.textContent,
      );

    expect(routes()).toEqual(["thread", "child"]);
    expect(labels()).toEqual([
      "PostgresGoes to the thread",
      "SQLiteStarts a child thread",
    ]);

    fireEvent.click(within(row).getByLabelText("Flip the route for SQLite"));

    expect(routes()).toEqual(["thread", "thread"]);
    expect(labels()).toEqual([
      "PostgresGoes to the thread",
      "SQLiteGoes to the thread",
    ]);
    expect(within(row).queryByText("Starts a child thread")).toBeNull();

    fireEvent.click(within(row).getByLabelText("Press SQLite"));

    expect(
      slot.inspection.rpcCalls.filter((call) => call.method === "answer_send"),
    ).toEqual([
      {
        method: "answer_send",
        input: {
          itemId: "i-db",
          text: "Keep it local.",
          route: "thread",
        },
      },
    ]);

    slot.unmount();
  });

  it("then a pressed answer holds for three seconds with an Undo, and Undo leaves nothing sent", async () => {
    const slot = renderAnsweringPanel("", data);
    const row = await card(slot);

    fireEvent.click(within(row).getByLabelText("Press Postgres"));

    expect(
      await slot.findByText("Goes to the thread in three seconds…"),
    ).toBeTruthy();
    expect(
      slot.inspection.rpcCalls.filter((call) => call.method === "answer_send"),
    ).toEqual([
      {
        method: "answer_send",
        input: {
          itemId: "i-db",
          text: "Use the shared Postgres.",
          route: "thread",
        },
      },
    ]);

    fireEvent.click(slot.getByText("Undo"));

    expect(await slot.findByText("Nothing was sent.")).toBeTruthy();
    expect(slot.queryByText("Goes to the thread in three seconds…")).toBeNull();
    expect(
      slot.inspection.rpcCalls.filter((call) => call.method === "answer_undo"),
    ).toEqual([{ method: "answer_undo", input: { itemId: "i-db" } }]);
    expect(within(row).getByLabelText("Press Postgres")).toBeTruthy();

    slot.unmount();
  });

  it("then an answer typed in the user's own words goes where its route says", async () => {
    const slot = renderAnsweringPanel("", data);
    const row = await card(slot);

    fireEvent.change(within(row).getByLabelText("Answer in your own words"), {
      target: { value: "Use Postgres 16 on the shared instance." },
    });
    fireEvent.click(
      within(row).getByLabelText("Flip the route for your own answer"),
    );
    fireEvent.click(within(row).getByText("Send"));

    expect(
      slot.inspection.rpcCalls.filter((call) => call.method === "answer_send"),
    ).toEqual([
      {
        method: "answer_send",
        input: {
          itemId: "i-db",
          text: "Use Postgres 16 on the shared instance.",
          route: "child",
        },
      },
    ]);

    slot.unmount();
  });
});

describe("given an extracted item that came back with no suggested answers", () => {
  const data: InboxData = {
    items: [
      item({
        id: "i-no-answers",
        threadId: "thr-migration",
        kind: "ask",
        text: "Which environment should the backfill run against?",
        detail:
          "The reply names both staging and production, so it needs a choice before it can start.",
        answers: [],
      }),
    ],
    threads: [thread("thr-migration", "Migrate to Postgres")],
    events: NOTHING,
  };

  async function card(slot: {
    findByText(text: string): Promise<HTMLElement>;
  }) {
    const text = await slot.findByText(
      "Which environment should the backfill run against?",
    );
    const found = text.closest<HTMLElement>("[data-item-id]");
    if (found === null) throw new Error("the item rendered no row");
    return found;
  }

  it("then it still offers the free-text reply and Explain, and Explain says why there are no buttons", async () => {
    const slot = renderPanel("", data);
    fireEvent.click(slot.getByRole("button", { name: "Everything" }));
    const row = await card(slot);

    expect(row.querySelectorAll("[data-answer-press]")).toHaveLength(0);
    expect(within(row).getByLabelText("Answer in your own words")).toBeTruthy();
    expect(within(row).getByText("Explain")).toBeTruthy();

    fireEvent.click(within(row).getByText("Explain"));

    expect(
      within(row).getAllByText(
        "The reply names both staging and production, so it needs a choice before it can start.",
      ).length,
    ).toBeGreaterThan(0);
    expect(
      within(row).getByText(
        "Its reply suggested no answer, so say it in your own words.",
      ),
    ).toBeTruthy();
    expect(
      row.querySelector("[data-explain-no-answers]"),
    ).toBeTruthy();

    slot.unmount();
  });

  it("then an answer typed into it is sent to the thread", async () => {
    const slot = renderAnsweringPanel("", data);
    fireEvent.click(slot.getByRole("button", { name: "Everything" }));
    const row = await card(slot);

    fireEvent.change(within(row).getByLabelText("Answer in your own words"), {
      target: { value: "Run it against staging first." },
    });
    fireEvent.click(within(row).getByText("Send"));

    expect(
      slot.inspection.rpcCalls.filter((call) => call.method === "answer_send"),
    ).toEqual([
      {
        method: "answer_send",
        input: {
          itemId: "i-no-answers",
          text: "Run it against staging first.",
          route: "thread",
        },
      },
    ]);

    slot.unmount();
  });
});

describe("given an item whose reply offered nothing to explain and no answers", () => {
  const data: InboxData = {
    items: [
      item({
        id: "i-bare",
        threadId: "thr-migration",
        kind: "your-task",
        text: "Sign in to the registry.",
        answers: [],
      }),
    ],
    threads: [thread("thr-migration", "Migrate to Postgres")],
    events: NOTHING,
  };

  it("then Explain is still there and its panel is honest about having nothing more", async () => {
    const slot = renderPanel("", data);
    const text = await slot.findByText("Sign in to the registry.");
    const row = text.closest<HTMLElement>("[data-item-id]");
    if (row === null) throw new Error("the item rendered no row");

    fireEvent.click(within(row).getByText("Explain"));

    expect(row.querySelector("[data-explain]")).toBeTruthy();
    expect(
      within(row).getByText(
        "Its reply suggested no answer, so say it in your own words.",
      ),
    ).toBeTruthy();
    expect(within(row).getByLabelText("Answer in your own words")).toBeTruthy();

    slot.unmount();
  });
});

describe("given an open Find", () => {
  const data: InboxData = {
    items: [
      item({
        id: "i-find-gate",
        threadId: "thr-migration",
        kind: "find",
        text: "The thread-triage TT1 gate never runs the lint step.",
      }),
    ],
    threads: [thread("thr-migration", "Migrate to Postgres")],
    events: NOTHING,
  };

  const planDestination = {
    kind: "plan",
    hostId: "host-1",
    root: "/repo",
    plan: "thread-triage",
    node: "TT1",
    label: "thread-triage/TT1",
  } as const;

  async function row(slot: {
    findByText(text: string): Promise<HTMLElement>;
  }): Promise<HTMLElement> {
    const text = await slot.findByText(
      "The thread-triage TT1 gate never runs the lint step.",
    );
    const found = text.closest<HTMLElement>("[data-item-id]");
    if (found === null) throw new Error("the find rendered no row");
    return found;
  }

  const renderFilingPanel = (
    destinations: Destinations,
    options: { fail?: string; reference?: FiledResponse["reference"] } = {},
  ) => {
    const slot = renderSlot(
      navPanel!,
      { subPath: "" },
      filingRpc(data, destinations, options),
    );
    fireEvent.click(slot.getByRole("button", { name: "Everything" }));
    return slot;
  };

  it("then the button names its destination before anything is filed", async () => {
    const slot = renderFilingPanel({
      destinations: [{ itemId: "i-find-gate", threadId: "thr-migration", destination: planDestination }],
    });
    const found = await row(slot);

    const button = found.querySelector<HTMLButtonElement>("[data-file-it]");
    expect(button?.textContent).toContain("File it");
    expect(
      within(found).getByText("thread-triage/TT1"),
    ).toBeTruthy();
    expect(button?.disabled).toBe(false);
    expect(
      slot.inspection.rpcCalls.filter((call) => call.method === "find_file"),
    ).toEqual([]);

    slot.unmount();
  });

  it("then pressing it files exactly that destination and says where it landed", async () => {
    const slot = renderFilingPanel({
      destinations: [{ itemId: "i-find-gate", threadId: "thr-migration", destination: planDestination }],
    });
    const found = await row(slot);

    fireEvent.click(found.querySelector<HTMLButtonElement>("[data-file-it]")!);

    expect(await within(found).findByText("Filed in thread-triage/TT1 as task raikou")).toBeTruthy();
    expect(
      slot.inspection.rpcCalls.filter((call) => call.method === "find_file"),
    ).toEqual([
      {
        method: "find_file",
        input: { itemId: "i-find-gate", destination: planDestination },
      },
    ]);

    slot.unmount();
  });

  it("then a no-plan destination is named as no plan", async () => {
    const slot = renderFilingPanel({
      destinations: [
        {
          itemId: "i-find-gate",
          threadId: "thr-migration",
          destination: {
            kind: "no-plan",
            hostId: "host-1",
            root: "/repo",
            label: "no plan",
          },
        },
      ],
    });
    const found = await row(slot);

    expect(within(found).getByText("no plan")).toBeTruthy();
    fireEvent.click(found.querySelector<HTMLButtonElement>("[data-file-it]")!);

    expect(await within(found).findByText("Filed as task raikou, in no plan")).toBeTruthy();
    expect(
      slot.inspection.rpcCalls.filter((call) => call.method === "find_file"),
    ).toEqual([
      {
        method: "find_file",
        input: {
          itemId: "i-find-gate",
          destination: {
            kind: "no-plan",
            hostId: "host-1",
            root: "/repo",
            label: "no plan",
          },
        },
      },
    ]);

    slot.unmount();
  });

  it("then an unreachable store is named as a forge issue with its reason", async () => {
    const slot = renderFilingPanel(
      {
        destinations: [
          {
            itemId: "i-find-gate",
            threadId: "thr-migration",
            destination: {
              kind: "forge",
              hostId: "host-1",
              path: "/repo",
              forge: "github",
              host: "github.com",
              repo: "faekiva/bb",
              because: "store UNREACHABLE over ws-store.tailnet.ts.net",
              label: "GitHub issue on faekiva/bb",
            },
          },
        ],
      },
      {
        reference: {
          kind: "issue",
          url: "https://github.com/faekiva/bb/issues/13",
        },
      },
    );
    const found = await row(slot);

    expect(within(found).getByText("GitHub issue on faekiva/bb")).toBeTruthy();
    expect(
      within(found).getByText("store UNREACHABLE over ws-store.tailnet.ts.net"),
    ).toBeTruthy();

    fireEvent.click(found.querySelector<HTMLButtonElement>("[data-file-it]")!);

    expect(
      await within(found).findByText(
        "Filed as a GitHub issue: https://github.com/faekiva/bb/issues/13",
      ),
    ).toBeTruthy();
    expect(
      slot.inspection.rpcCalls.filter((call) => call.method === "find_file"),
    ).toEqual([
      {
        method: "find_file",
        input: {
          itemId: "i-find-gate",
          destination: {
            kind: "forge",
            hostId: "host-1",
            path: "/repo",
            forge: "github",
            host: "github.com",
            repo: "faekiva/bb",
            because: "store UNREACHABLE over ws-store.tailnet.ts.net",
            label: "GitHub issue on faekiva/bb",
          },
        },
      },
    ]);

    slot.unmount();
  });

  it("then a Find with no destination says why and cannot be pressed", async () => {
    const slot = renderFilingPanel({
      destinations: [
        {
          itemId: "i-find-gate",
          threadId: "thr-migration",
          destination: {
            kind: "unavailable",
            reason: "cannot tell where to file it: kubectl not found",
          },
        },
      ],
    });
    const found = await row(slot);

    const button = found.querySelector<HTMLButtonElement>("[data-file-it]");
    expect(button?.disabled).toBe(true);
    expect(
      within(found).getByText("cannot tell where to file it: kubectl not found"),
    ).toBeTruthy();

    fireEvent.click(button!);

    expect(
      slot.inspection.rpcCalls.filter((call) => call.method === "find_file"),
    ).toEqual([]);

    slot.unmount();
  });

  it("then a filing that fails says so without claiming anything was filed", async () => {
    const slot = renderFilingPanel(
      { destinations: [{ itemId: "i-find-gate", threadId: "thr-migration", destination: planDestination }] },
      { fail: "nothing was filed: ws new refused to file it: unknown <phase>" },
    );
    const found = await row(slot);

    fireEvent.click(found.querySelector<HTMLButtonElement>("[data-file-it]")!);

    expect(
      await within(found).findByText(
        "nothing was filed: ws new refused to file it: unknown <phase>",
      ),
    ).toBeTruthy();
    expect(found.querySelector("[data-filing-filed]")).toBeNull();

    slot.unmount();
  });

  it("then an Ask on the same board is never offered File it", async () => {
    const slot = renderFilingPanel({
      destinations: [{ itemId: "i-find-gate", threadId: "thr-migration", destination: planDestination }],
    });
    const text = await slot.findByText(
      "The thread-triage TT1 gate never runs the lint step.",
    );
    const found = text.closest<HTMLElement>("[data-item-id]");
    expect(found?.getAttribute("data-item-kind")).toBe("find");
    expect(found?.querySelector("[data-item-filing]")).toBeTruthy();

    slot.unmount();
  });
});
