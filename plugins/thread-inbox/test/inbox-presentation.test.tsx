// @vitest-environment jsdom
import { cleanup, fireEvent, within } from "@testing-library/react";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { afterEach, describe, expect, it } from "vitest";
import { inboxRpcContract } from "../src/rpc.js";
import { eventLabel } from "../src/ui/events.js";
import type {
  InboxEvent,
  InboxItem,
  InboxThread,
  PrEntry,
} from "../src/ui/types.js";
import { AT, item, thread } from "./inbox-fixtures.js";

const app = await loadPluginApp(() => import("../app.js"));
const navPanel = app.navPanels[0];

if (navPanel === undefined) throw new Error("app registers no inbox panel");

const THREE_MONTHS_AGO = new Date(
  Date.now() - 90 * 24 * 60 * 60 * 1000,
).toISOString();

const TWO_HOURS_AGO = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();

const PR_ENTRY: PrEntry = {
  itemId: "i-pr-681",
  threadId: "thr-council-r4",
  pullRequest: {
    forge: "forgejo",
    host: "mira.example.test",
    repo: "faekiva/monorepo",
    number: 681,
    url: "https://mira.example.test/faekiva/monorepo/pulls/681",
    title: "Secret-gate writes on the review task",
    state: "open",
    draft: false,
    branch: "bb/council-r4",
    baseBranch: "main",
    mergeability: "conflicting",
    mergeState: "dirty",
    checks: {
      total: 2,
      passing: 1,
      failing: [{ name: "plugin gate", url: null, summary: null }],
      pending: [],
    },
    review: "none",
  },
  phase: "blocked",
  reasons: ["conflicts with main", "1 check is failing (plugin gate)"],
  actions: [
    {
      action: "fix-check",
      label: "Fix check",
      enabled: true,
      hint: "Fixes plugin gate on bb/council-r4",
    },
    {
      action: "resolve-conflicts",
      label: "Resolve conflicts",
      enabled: true,
      hint: "Merges main into bb/council-r4 and resolves what conflicts",
    },
    {
      action: "land",
      label: "Land",
      enabled: true,
      hint: "Waits for the checks, fixes conflicts, then merges it",
    },
  ],
  observedAt: AT,
};

interface InboxData {
  items: readonly InboxItem[];
  threads: readonly InboxThread[];
  events?: readonly InboxEvent[];
  pullRequests?: readonly PrEntry[];
}

function rpc(data: InboxData) {
  const pressed: { itemId: string; action: string }[] = [];
  return {
    pressed,
    transport: {
      experimental_rpcContract: inboxRpcContract,
      rpc: {
        items_list: () => ({ items: data.items }),
        threads_list: () => ({ threads: data.threads }),
        changelog_list: () => ({ events: data.events ?? [] }),
        answers_pending: () => ({ answers: [] }),
        find_destinations: () => ({ destinations: [] }),
        prs_list: () => ({
          pullRequests: data.pullRequests ?? [],
          problems: [],
          checkedAt: AT,
        }),
        pr_action: (input: unknown) => {
          const press = input as { itemId: string; action: string };
          pressed.push(press);
          return {
            itemId: press.itemId,
            action: press.action,
            childThreadId: "thr-child-681",
          };
        },
      },
    },
  };
}

function renderPanel(data: InboxData, subPath = "") {
  const { pressed, transport } = rpc(data);
  const slot = renderSlot(navPanel!, { subPath }, transport);
  return { slot, pressed };
}

function rowOf(slot: { container: HTMLElement }, itemId: string): HTMLElement {
  const found = slot.container.querySelector<HTMLElement>(
    `[data-item-id="${itemId}"]`,
  );
  if (found === null) throw new Error(`no row for ${itemId}`);
  return found;
}

function showEverything(slot: { container: HTMLElement }) {
  fireEvent.click(
    within(slot.container).getByRole("button", { name: "Everything" }),
  );
}

afterEach(() => {
  cleanup();
});

describe("given an Ask whose extraction wrote why it is here", () => {
  const detail =
    "E1 is the reattach path that files a second ask when the grant is unsettled; E2 is the grant write that leaves it unsettled. Holding the round means fixing both before it lands.";
  const data: InboxData = {
    items: [
      item({
        id: "i-e1",
        threadId: "thr-council-r4",
        kind: "ask",
        text: "The rework budget is spent — do you hold the task for E1 and E2, or accept the round as-is?",
        detail,
        blocking: true,
        answers: [
          {
            label: "Hold for E1 + E2",
            text: "Hold the task until both are fixed.",
            route: "thread",
          },
          {
            label: "Accept as-is",
            text: "Accept the round as it stands.",
            route: "thread",
          },
        ],
      }),
    ],
    threads: [thread("thr-council-r4", "council r4 · PR #681 secret-gate writes")],
  };

  it("then the row carries the explanation without a press, and Explain still has it", async () => {
    const { slot } = renderPanel(data);

    await slot.findByText("Hold for E1 + E2");
    const row = rowOf(slot, "i-e1");
    const inline = row.querySelector("[data-item-detail]");
    expect(inline?.textContent).toBe(detail);
    expect(inline?.className).toContain("line-clamp-2");

    fireEvent.click(within(row).getByText("Explain"));

    expect(within(row).getAllByText(detail)).toHaveLength(2);
    slot.unmount();
  });
});

describe("given PR #681's parent thread and its five review seats", () => {
  const seats = [1, 2, 3, 4, 5].map((seat) => `thr-council-r4-s${String(seat)}`);
  const data: InboxData = {
    items: [
      item({
        id: "i-parent-find",
        threadId: "thr-council-r4",
        kind: "find",
        text: "The secret gate writes without checking the grant.",
      }),
      ...seats.map((threadId, index) =>
        item({
          id: `i-find-${String(index)}`,
          threadId,
          kind: "find",
          text: `Seat ${String(index + 1)}: the reattach GET falls through.`,
        }),
      ),
    ],
    threads: [
      thread("thr-council-r4", "council r4 · PR #681 secret-gate writes"),
      ...seats.map((threadId, index) =>
        thread(threadId, `council r4 s${String(index + 1)}`, "thr-council-r4"),
      ),
    ],
  };

  it("then the kind section nests every child under the parent instead of flattening them", async () => {
    const { slot } = renderPanel(data);

    showEverything(slot);

    const finds = await slot.findByRole("region", { name: "Finds" });
    const top = finds.querySelector("ul");
    expect(top?.children).toHaveLength(1);

    const parent = finds.querySelector('[data-thread-group="thr-council-r4"]');
    const firstSeat = finds.querySelector(
      '[data-thread-group="thr-council-r4-s1"]',
    );
    expect(parent?.contains(firstSeat ?? null)).toBe(true);
    for (const seat of seats) {
      expect(parent?.querySelector(`[data-thread-group="${seat}"]`)).toBeTruthy();
    }
    expect(within(finds).getByText("council r4 s3")).toBeTruthy();
    expect(
      within(finds).getByText("The secret gate writes without checking the grant."),
    ).toBeTruthy();
    slot.unmount();
  });
});

describe("given a grandparent and a grandchild reporting a find, with a thread between them that reports none", () => {
  const data: InboxData = {
    items: [
      item({
        id: "i-parent-find",
        threadId: "thr-parent",
        kind: "find",
        text: "The parent thread found a stale lock.",
      }),
      item({
        id: "i-grandchild-find",
        threadId: "thr-grandchild",
        kind: "find",
        text: "The grandchild thread found a missing preview.",
      }),
    ],
    threads: [
      thread("thr-parent", "Parent work"),
      thread("thr-child", "Child work", "thr-parent"),
      thread("thr-grandchild", "Grandchild work", "thr-child"),
    ],
  };

  it("then both finds render once under one forest, with exact counts", async () => {
    const { slot } = renderPanel(data);
    showEverything(slot);

    const finds = await slot.findByRole("region", { name: "Finds" });
    expect(finds.querySelector("ul")?.children).toHaveLength(1);
    expect(finds.querySelectorAll('[data-item-kind="find"]')).toHaveLength(2);
    for (const id of ["i-parent-find", "i-grandchild-find"]) {
      expect(
        slot.container.querySelectorAll(`[data-item-id="${id}"]`),
      ).toHaveLength(1);
    }

    const root = finds.querySelector('[data-thread-group="thr-parent"]');
    const middle = finds.querySelector('[data-thread-group="thr-child"]');
    expect(root?.contains(middle ?? null)).toBe(true);
    expect(root?.textContent).toContain("2 open");
    expect(middle?.textContent).toContain("1 open");
    expect(finds.querySelector("h2 span")?.textContent).toBe("2");
    slot.unmount();
  });
});

describe("given a parent ask the default filter hides and a child ask that needs the user", () => {
  const data: InboxData = {
    items: [
      item({
        id: "i-parent-ask",
        threadId: "thr-parent",
        kind: "ask",
        text: "Which colour should the badge be?",
      }),
      item({
        id: "i-child-ask",
        threadId: "thr-child",
        kind: "ask",
        text: "Which database should the migration use?",
        blocking: true,
      }),
    ],
    threads: [
      thread("thr-parent", "Parent work"),
      thread("thr-child", "Child work", "thr-parent"),
    ],
  };

  it("then the child stays under its parent, once, and the hidden ask is not counted", async () => {
    const { slot } = renderPanel(data);

    const asks = await slot.findByRole("region", { name: "Asks" });
    expect(asks.querySelectorAll('[data-item-kind="ask"]')).toHaveLength(1);
    expect(
      slot.container.querySelectorAll('[data-item-id="i-child-ask"]'),
    ).toHaveLength(1);
    expect(
      slot.container.querySelectorAll('[data-item-id="i-parent-ask"]'),
    ).toHaveLength(0);

    const root = asks.querySelector('[data-thread-group="thr-parent"]');
    expect(root?.textContent).toContain("1 open");
    expect(asks.querySelector("h2 span")?.textContent).toBe("1");
    expect(slot.getByText("1 more open item hidden")).toBeTruthy();

    showEverything(slot);

    expect(
      await slot.findByText("Which colour should the badge be?"),
    ).toBeTruthy();
    expect(
      slot.container.querySelectorAll('[data-item-id="i-child-ask"]'),
    ).toHaveLength(1);
    expect(
      slot.container.querySelectorAll('[data-item-id="i-parent-ask"]'),
    ).toHaveLength(1);
    expect(
      slot.container.querySelector('[aria-label="Asks"] h2 span')?.textContent,
    ).toBe("2");
    slot.unmount();
  });
});

describe("given a thread whose only item is a mid-flight Status", () => {
  const data: InboxData = {
    items: [
      item({
        id: "i-status-mid",
        threadId: "thr-mudkip",
        kind: "status",
        text: "Mid-edit on the ws.ts and status.ts changes.",
      }),
      item({
        id: "i-status-ask",
        threadId: "thr-migration",
        kind: "status",
        text: "Waiting on the review of the retry change.",
      }),
      item({
        id: "i-ask",
        threadId: "thr-migration",
        kind: "ask",
        text: "Which database should the migration use?",
        blocking: true,
      }),
    ],
    threads: [
      thread("thr-mudkip", "music-library/mudkip"),
      thread("thr-migration", "Migrate to Postgres"),
    ],
  };

  it("then each status is a read-only line, and no status is an item row", async () => {
    const { slot } = renderPanel(data);

    const standing = await slot.findByRole("region", {
      name: "Where threads stand",
    });
    expect(
      within(standing).getByText("Mid-edit on the ws.ts and status.ts changes."),
    ).toBeTruthy();
    expect(
      within(standing).getByText("Waiting on the review of the retry change."),
    ).toBeTruthy();

    const mid = standing.querySelector('[data-thread-status="thr-mudkip"]');
    expect(mid?.querySelector("textarea")).toBeNull();
    expect(mid?.querySelector("[data-explain-toggle]")).toBeNull();
    expect(within(mid as HTMLElement).getByText("nothing waiting")).toBeTruthy();
    expect(slot.container.querySelector('[data-item-kind="status"]')).toBeNull();
    slot.unmount();
  });

  it("then the badge count and the sidebar leave the status-only thread out", async () => {
    const sidebar = navPanel?.experimental_sidebar;
    if (sidebar === undefined) throw new Error("no sidebar registered");
    const { transport } = rpc(data);
    const slot = renderSlot({ component: sidebar }, { subPath: "" }, transport);

    expect(await slot.findByText("Migrate to Postgres")).toBeTruthy();
    expect(slot.queryByText("music-library/mudkip")).toBeNull();
    const inbox = within(slot.getByRole("button", { name: /Inbox/u }));
    expect(inbox.getByText("1")).toBeTruthy();
    slot.unmount();
  });
});

describe("given claims a verifier has not settled, is checking, confirmed and refuted", () => {
  const data: InboxData = {
    items: [
      item({
        id: "i-unchecked",
        threadId: "thr-migration",
        kind: "find",
        text: "The health check is broken.",
        premise: "https://example.test/health",
        verification: "unverified",
      }),
      item({
        id: "i-timed-out",
        threadId: "thr-migration",
        kind: "find",
        text: "The nightly backup leaves a lock behind.",
        premise: "the nightly backup leaves a lock behind",
        verification: "unverified",
        verificationEvidence: "The verifier thread did not finish within 120s.",
      }),
      item({
        id: "i-checking",
        threadId: "thr-migration",
        kind: "find",
        text: "The deploy script drops the lock.",
        premise: "the deploy script drops the lock",
        verification: "verifying",
      }),
      item({
        id: "i-verified",
        threadId: "thr-migration",
        kind: "find",
        text: "The nightly backup runs twice.",
        premise: "the nightly backup runs twice",
        verification: "verified",
        verificationEvidence: "Ran the backup twice; both runs wrote a full dump.",
      }),
      item({
        id: "i-refuted",
        threadId: "thr-migration",
        kind: "find",
        text: "The URL returns a 404.",
        premise: "https://example.test/health",
        verification: "refuted",
      }),
    ],
    threads: [thread("thr-migration", "Migrate to Postgres")],
  };

  it("then a check that never settled is never worded as if the claim looked false", async () => {
    const { slot } = renderPanel(data);
    showEverything(slot);

    const finds = await slot.findByRole("region", { name: "Finds" });
    expect(within(finds).queryByText("Unverified")).toBeNull();

    const unchecked = rowOf(slot, "i-unchecked").querySelector(
      '[data-verification="unverified"]',
    );
    expect(unchecked?.textContent).toBe("Not checked yet");
    expect(unchecked?.getAttribute("title")).toContain(
      "not a finding that it is false",
    );

    const checking = rowOf(slot, "i-checking").querySelector(
      '[data-verification="verifying"]',
    );
    expect(checking?.textContent).toBe("Checking…");
    expect(checking?.querySelector('[data-motion="spin"]')).toBeTruthy();

    const verified = rowOf(slot, "i-verified");
    expect(
      verified.querySelector('[data-verification="verified"]')?.textContent,
    ).toBe("Verified");
    expect(
      within(verified).getByText(
        "Ran the backup twice; both runs wrote a full dump.",
      ),
    ).toBeTruthy();

    const refuted = rowOf(slot, "i-refuted").querySelector(
      '[data-verification="refuted"]',
    );
    expect(refuted?.textContent).toBe("Refuted");
    expect(within(finds).getAllByText("Refuted")).toHaveLength(1);
    slot.unmount();
  });

  it("then a check that timed out shows its record as an unsettled check, never as suspicion of the claim", async () => {
    const { slot } = renderPanel(data);
    showEverything(slot);

    await slot.findByText("The nightly backup leaves a lock behind.");
    const row = rowOf(slot, "i-timed-out");

    const badge = row.querySelector('[data-verification="unverified"]');
    expect(badge?.textContent).toBe("Check did not settle");
    expect(badge?.getAttribute("title")).toContain(
      "not a finding that the claim is false",
    );

    const evidence = row.querySelector("[data-verification-evidence]");
    expect(evidence?.getAttribute("data-verification-evidence-state")).toBe(
      "unverified",
    );
    expect(evidence?.textContent).toBe(
      "The check did not settle: The verifier thread did not finish within 120s.",
    );
    expect(within(row).queryByText("Refuted")).toBeNull();
    slot.unmount();
  });
});

describe("given a pull request that blocks a thread", () => {
  const data: InboxData = {
    items: [
      item({
        id: "i-pr-681",
        threadId: "thr-council-r4",
        kind: "pr",
        text: "PR #681 is blocked on a failing plugin gate.",
      }),
    ],
    threads: [thread("thr-council-r4", "council r4 · PR #681 secret-gate writes")],
    pullRequests: [PR_ENTRY],
  };

  it("then the Inbox row offers the same actions as the PRs tab", async () => {
    const { slot, pressed } = renderPanel(data);
    showEverything(slot);

    await slot.findByText("PR #681 is blocked on a failing plugin gate.");
    const row = rowOf(slot, "i-pr-681");
    for (const label of ["Fix check", "Resolve conflicts", "Land"]) {
      expect(within(row).getByRole("button", { name: label })).toBeTruthy();
    }
    expect(within(row).getByText("1 check is failing (plugin gate)")).toBeTruthy();

    fireEvent.click(within(row).getByRole("button", { name: "Land" }));

    expect(
      await within(row).findByText("Started child thread thr-child-681"),
    ).toBeTruthy();
    expect(pressed).toEqual([{ itemId: "i-pr-681", action: "land" }]);
    slot.unmount();
  });

  it("then a row whose pull request is not read yet still routes to the PRs tab", async () => {
    const { slot } = renderPanel({ ...data, pullRequests: [] });
    showEverything(slot);

    await slot.findByText("PR #681 is blocked on a failing plugin gate.");
    const row = rowOf(slot, "i-pr-681");
    expect(within(row).getByText("Its state and actions are on the PRs tab.")).toBeTruthy();

    fireEvent.click(within(row).getByText("Open the PRs tab"));

    expect(await slot.findByText("No open thread has a pull request.")).toBeTruthy();
    slot.unmount();
  });
});

describe("given an old offer, a fresh blocking ask and noise the user did not ask for", () => {
  const data: InboxData = {
    items: [
      item({
        id: "i-offer-old",
        threadId: "thr-nostalgiatv",
        kind: "offer",
        text: "Land 452dd18c on the nostalgiatv branch.",
        createdAt: THREE_MONTHS_AGO,
      }),
      item({
        id: "i-ask-fresh",
        threadId: "thr-migration",
        kind: "ask",
        text: "Which database should the migration use?",
        blocking: true,
        createdAt: TWO_HOURS_AGO,
        answers: [
          { label: "Postgres", text: "Use Postgres.", route: "thread" },
        ],
      }),
      item({
        id: "i-task",
        threadId: "thr-migration",
        kind: "your-task",
        text: "Create the registry token only you can mint.",
      }),
      item({
        id: "i-pr-681",
        threadId: "thr-council-r4",
        kind: "pr",
        text: "PR #681 is blocked on a failing plugin gate.",
      }),
      item({
        id: "i-find",
        threadId: "thr-migration",
        kind: "find",
        text: "The health check is broken.",
      }),
    ],
    threads: [
      thread("thr-nostalgiatv", "Restrict pokemon movies on nostalgiatv"),
      thread("thr-migration", "Migrate to Postgres"),
      thread("thr-council-r4", "council r4 · PR #681 secret-gate writes"),
    ],
  };

  it("then the default view is what needs the user, with the rest one press away", async () => {
    const { slot } = renderPanel(data);

    expect(
      await slot.findByText("Which database should the migration use?"),
    ).toBeTruthy();
    expect(slot.getByText("Create the registry token only you can mint.")).toBeTruthy();
    expect(slot.queryByText("Land 452dd18c on the nostalgiatv branch.")).toBeNull();
    expect(slot.queryByText("The health check is broken.")).toBeNull();
    expect(slot.queryByText("PR #681 is blocked on a failing plugin gate.")).toBeNull();
    expect(slot.getByText("3 more open items hidden")).toBeTruthy();

    showEverything(slot);

    expect(
      await slot.findByText("Land 452dd18c on the nostalgiatv branch."),
    ).toBeTruthy();
    expect(slot.getByText("The health check is broken.")).toBeTruthy();
    expect(slot.queryByText("3 more open items hidden")).toBeNull();
    slot.unmount();
  });

  it("then every row says how long it has waited", async () => {
    const { slot } = renderPanel(data);
    await slot.findByText("Which database should the migration use?");
    showEverything(slot);

    const offer = rowOf(slot, "i-offer-old");
    expect(offer.querySelector("[data-item-age]")?.textContent).toBe(
      "opened 3mo ago",
    );
    const ask = rowOf(slot, "i-ask-fresh");
    expect(ask.querySelector("[data-item-age]")?.textContent).toBe(
      "opened 2h ago",
    );
    slot.unmount();
  });
});

describe("given threads whose titles are prompt fragments", () => {
  const data: InboxData = {
    items: [
      item({
        id: "i-noise",
        threadId: "thr-noise",
        kind: "ask",
        text: "Do we keep the completed-request record?",
        blocking: true,
      }),
    ],
    threads: [
      thread(
        "thr-noise",
        "continuing from @thread:thr_4mvcgwhuw3 , do we keep a record of completed rem…",
      ),
    ],
  };

  it("then the row names the thread without the mention or the fragments", async () => {
    const { slot } = renderPanel(data);

    await slot.findByText("Do we keep the completed-request record?");
    expect(
      slot.getByText("do we keep a record of completed rem"),
    ).toBeTruthy();
    expect(slot.queryByText(/@thread:/u)).toBeNull();
    slot.unmount();
  });
});

describe("given a changelog that carries an event kind the UI does not know yet", () => {
  it("then the feed labels it instead of hiding it", () => {
    expect(eventLabel("item-created")).toBe("Item created");
    expect(eventLabel("item-superseded")).toBe("Item superseded");
    expect(eventLabel("something_new")).toBe("Something new");
  });
});
