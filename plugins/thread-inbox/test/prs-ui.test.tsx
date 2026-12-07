// @vitest-environment jsdom
import { cleanup, fireEvent, within } from "@testing-library/react";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { afterEach, describe, expect, it } from "vitest";
import { inboxRpcContract } from "../src/rpc.js";
import { AT, TWO_THREADS } from "./inbox-fixtures.js";

const app = await loadPluginApp(() => import("../app.js"));
const navPanel = app.navPanels[0];

if (navPanel === undefined) throw new Error("app registers no inbox panel");

const PR_URL = "https://mira.example.test/faekiva/monorepo/pulls/12";

function actions(overrides: {
  fix?: boolean;
  conflicts?: boolean;
  land?: boolean;
}) {
  return [
    {
      action: "fix-check",
      label: "Fix check",
      enabled: overrides.fix ?? true,
      hint: "Fixes lint on branch bb/entei",
    },
    {
      action: "resolve-conflicts",
      label: "Resolve conflicts",
      enabled: overrides.conflicts ?? true,
      hint: "Merges main into bb/entei and resolves what conflicts",
    },
    {
      action: "land",
      label: "Land",
      enabled: overrides.land ?? true,
      hint: "Waits for the checks, fixes conflicts, then merges it",
    },
  ];
}

const ENTRIES = [
  {
    itemId: "i-pr-blocked",
    threadId: "thr-migration",
    pullRequest: {
      forge: "forgejo",
      host: "mira.example.test",
      repo: "faekiva/monorepo",
      number: 12,
      url: PR_URL,
      title: "Add the PRs tab",
      state: "open",
      draft: false,
      branch: "bb/thread-triage-entei",
      baseBranch: "main",
      mergeability: "conflicting",
      mergeState: "dirty",
      checks: {
        total: 3,
        passing: 1,
        failing: [{ name: "lint", url: null, summary: null }],
        pending: [],
      },
      review: "none",
    },
    phase: "blocked",
    reasons: ["conflicts with main", "1 check is failing (lint)"],
    actions: actions({}),
    observedAt: AT,
  },
  {
    itemId: "i-pr-ready",
    threadId: "thr-flaky-test",
    pullRequest: {
      forge: "github",
      host: "github.com",
      repo: "faekiva/bb",
      number: 21,
      url: "https://github.com/faekiva/bb/pull/21",
      title: "Retry the flaky gate",
      state: "open",
      draft: false,
      branch: "fix/gate",
      baseBranch: "main",
      mergeability: "mergeable",
      mergeState: "clean",
      checks: { total: 2, passing: 2, failing: [], pending: [] },
      review: "approved",
    },
    phase: "ready",
    reasons: [
      "no conflicts with main",
      "2 checks passed",
      "a reviewer approved it",
    ],
    actions: actions({}),
    observedAt: AT,
  },
  {
    itemId: "i-pr-waiting",
    threadId: "thr-migration",
    pullRequest: {
      forge: "forgejo",
      host: "mira.example.test",
      repo: "faekiva/monorepo",
      number: 14,
      url: "https://mira.example.test/faekiva/monorepo/pulls/14",
      title: "Tidy the runbook",
      state: "open",
      draft: false,
      branch: "docs/runbook",
      baseBranch: "main",
      mergeability: "mergeable",
      mergeState: "clean",
      checks: {
        total: 2,
        passing: 0,
        failing: [],
        pending: [
          { name: "lint", url: null, summary: null },
          { name: "unit", url: null, summary: null },
        ],
      },
      review: "review-required",
    },
    phase: "waiting",
    reasons: [
      "waiting on 2 checks (lint, unit)",
      "waiting on a required review",
    ],
    actions: actions({ fix: false, conflicts: false, land: true }),
    observedAt: AT,
  },
];

interface Pressed {
  itemId: string;
  action: string;
}

function prsRpc(pressed: Pressed[], listed = ENTRIES) {
  return {
    experimental_rpcContract: inboxRpcContract,
    rpc: {
      items_list: () => ({ items: [] }),
      threads_list: () => ({ threads: TWO_THREADS }),
      changelog_list: () => ({ events: [] }),
      answers_pending: () => ({ answers: [] }),
      find_destinations: () => ({ destinations: [] }),
      prs_list: () => ({
        pullRequests: listed,
        problems: [],
        checkedAt: AT,
      }),
      pr_action: (input: unknown) => {
        const press = input as Pressed;
        pressed.push(press);
        return {
          itemId: press.itemId,
          action: press.action,
          childThreadId: "thr-child-9",
        };
      },
    },
  };
}

function renderPrs(pressed: Pressed[], listed = ENTRIES) {
  const slot = renderSlot(navPanel!, { subPath: "" }, prsRpc(pressed, listed));
  fireEvent.mouseDown(slot.getByRole("tab", { name: "PRs" }), { button: 0 });
  return slot;
}

afterEach(() => {
  cleanup();
});

describe("given open threads whose branches have pull requests", () => {
  it("then PRs shows blocked, ready and waiting, each with what stops it", async () => {
    const pressed: Pressed[] = [];
    const slot = renderPrs(pressed);

    const blocked = await slot.findByRole("region", { name: "Blocked" });
    expect(await within(blocked).findByText("Add the PRs tab")).toBeTruthy();
    expect(within(blocked).getByText("#12")).toBeTruthy();
    expect(within(blocked).getByText("conflicts with main")).toBeTruthy();
    expect(within(blocked).getByText("1 check is failing (lint)")).toBeTruthy();
    expect(within(blocked).getByText("Migrate to Postgres")).toBeTruthy();
    expect(
      within(blocked).getByText("Forgejo mira.example.test/faekiva/monorepo"),
    ).toBeTruthy();

    const ready = slot.getByRole("region", { name: "Ready" });
    expect(within(ready).getByText("Retry the flaky gate")).toBeTruthy();
    expect(within(ready).getByText("2 checks passed")).toBeTruthy();

    const waiting = slot.getByRole("region", { name: "Waiting" });
    expect(within(waiting).getByText("Tidy the runbook")).toBeTruthy();
    expect(
      within(waiting).getByText("waiting on 2 checks (lint, unit)"),
    ).toBeTruthy();

    expect(pressed).toEqual([]);
    slot.unmount();
  });

  it("then Fix check, Resolve conflicts and Land sit on every open pull request", async () => {
    const pressed: Pressed[] = [];
    const slot = renderPrs(pressed);

    const blocked = await slot.findByRole("region", { name: "Blocked" });
    for (const label of ["Fix check", "Resolve conflicts", "Land"]) {
      expect(within(blocked).getByRole("button", { name: label })).toBeTruthy();
    }

    slot.unmount();
  });

  it("then an action that cannot help is offered disabled", async () => {
    const pressed: Pressed[] = [];
    const slot = renderPrs(pressed);

    const waiting = await slot.findByRole("region", { name: "Waiting" });
    const fix = within(waiting).getByRole("button", {
      name: "Fix check",
    }) as HTMLButtonElement;
    expect(fix.disabled).toBe(true);
    expect(within(waiting).getByRole("button", { name: "Land" })).toBeTruthy();

    slot.unmount();
  });
});

describe("given the user presses Land on a ready pull request", () => {
  it("then exactly that action forks one child thread, only after the press", async () => {
    const pressed: Pressed[] = [];
    const slot = renderPrs(pressed);
    const ready = await slot.findByRole("region", { name: "Ready" });
    expect(pressed).toEqual([]);

    fireEvent.click(within(ready).getByRole("button", { name: "Land" }));

    expect(
      await within(ready).findByText("Started child thread thr-child-9"),
    ).toBeTruthy();
    expect(pressed).toEqual([{ itemId: "i-pr-ready", action: "land" }]);

    slot.unmount();
  });

  it("then pressing a thread's name opens that thread's inbox view", async () => {
    const pressed: Pressed[] = [];
    const slot = renderPrs(pressed);
    const blocked = await slot.findByRole("region", { name: "Blocked" });

    fireEvent.click(within(blocked).getByText("Migrate to Postgres"));

    expect(slot.inspection.navigateCalls).toContainEqual({
      method: "toPluginPanel",
      path: "inbox",
      options: { subPath: "thread/thr-migration" },
    });

    slot.unmount();
  });
});

describe("given no open thread has a pull request", () => {
  it("then PRs says so instead of an empty board", async () => {
    const slot = renderPrs([], []);

    expect(
      await slot.findByText("No open thread has a pull request."),
    ).toBeTruthy();

    slot.unmount();
  });
});

describe("given a thread whose pull request could not be read", () => {
  it("then the reason is listed under Could not check", async () => {
    const slot = renderSlot(
      navPanel!,
      { subPath: "" },
      {
        experimental_rpcContract: inboxRpcContract,
        rpc: {
          ...prsRpc([]).rpc,
          prs_list: () => ({
            pullRequests: [],
            problems: [
              {
                threadId: "thr-flaky-test",
                problem: "the thread's checkout has no forge remote",
              },
            ],
            checkedAt: AT,
          }),
        },
      },
    );
    fireEvent.mouseDown(slot.getByRole("tab", { name: "PRs" }), { button: 0 });

    const problems = await slot.findByRole("region", {
      name: "Could not check",
    });
    expect(problems.textContent).toContain(
      "the thread's checkout has no forge remote",
    );

    slot.unmount();
  });
});
