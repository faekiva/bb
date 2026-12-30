import { describe, expect, it } from "vitest";
import {
  handoffCommand,
  ladderReset,
  nudgeText,
  parseBandLadder,
  planNudge,
  rungForBand,
  usagePercent,
} from "./policy.js";

describe("band ladder setting", () => {
  it("parses a comma-separated ladder into ascending percentages", () => {
    expect(parseBandLadder("20,40,60")).toEqual([20, 40, 60]);
    expect(parseBandLadder(" 60 , 20 ")).toEqual([20, 60]);
    expect(parseBandLadder("20,,40")).toEqual([20, 40]);
    expect(parseBandLadder("35")).toEqual([35]);
  });

  it("rejects values it could not act on", () => {
    expect(parseBandLadder("")).toBeNull();
    expect(parseBandLadder(" , ")).toBeNull();
    expect(parseBandLadder("0,20")).toBeNull();
    expect(parseBandLadder("20,100")).toBeNull();
    expect(parseBandLadder("20,20")).toBeNull();
    expect(parseBandLadder("20%,40%")).toBeNull();
    expect(parseBandLadder("twenty")).toBeNull();
  });
});

describe("context usage", () => {
  it("is the share of the window the provider reported", () => {
    expect(
      usagePercent({ usedTokens: 210_000, modelContextWindow: 1_000_000 }),
    ).toBeCloseTo(21);
    expect(usagePercent({ usedTokens: 0, modelContextWindow: 1_000_000 })).toBe(
      0,
    );
  });

  it("is unknown without a usable window", () => {
    expect(usagePercent(null)).toBeNull();
    expect(usagePercent(undefined)).toBeNull();
    expect(usagePercent({ usedTokens: 5, modelContextWindow: 0 })).toBeNull();
    expect(
      usagePercent({ usedTokens: -1, modelContextWindow: 1_000 }),
    ).toBeNull();
  });
});

describe("nudge planning", () => {
  const bands = [20, 40, 60];

  it("owes nothing below the first band", () => {
    expect(planNudge({ percentUsed: 19.9, bands, sentBands: [] })).toEqual({
      kind: "none",
      reason: "below-first-band",
    });
  });

  it("owes the highest crossed band, with its rung", () => {
    expect(planNudge({ percentUsed: 21, bands, sentBands: [] })).toEqual({
      kind: "nudge",
      band: 20,
      rung: "plan",
    });
    expect(planNudge({ percentUsed: 45, bands, sentBands: [20] })).toEqual({
      kind: "nudge",
      band: 40,
      rung: "write",
    });
    expect(planNudge({ percentUsed: 61, bands, sentBands: [20, 40] })).toEqual({
      kind: "nudge",
      band: 60,
      rung: "handoff",
    });
  });

  it("collapses a jump across bands into one reminder", () => {
    expect(planNudge({ percentUsed: 55, bands, sentBands: [] })).toEqual({
      kind: "nudge",
      band: 40,
      rung: "write",
    });
  });

  it("owes nothing once every crossed band was sent", () => {
    expect(
      planNudge({ percentUsed: 75, bands, sentBands: [20, 40, 60] }),
    ).toEqual({ kind: "none", reason: "already-nudged" });
  });

  it("gives a one-band ladder the handoff rung and a two-band ladder the warning", () => {
    expect(rungForBand(30, [30])).toBe("handoff");
    expect(rungForBand(20, [20, 60])).toBe("plan");
    expect(rungForBand(60, [20, 60])).toBe("handoff");
    expect(rungForBand(20, [20, 40, 80])).toBe("plan");
    expect(rungForBand(40, [20, 40, 80])).toBe("write");
    expect(rungForBand(80, [20, 40, 80])).toBe("handoff");
  });
});

describe("ladder reset", () => {
  it("rewinds when the window drops well below the last reminder", () => {
    expect(ladderReset(61, 44)).toBe(true);
    expect(ladderReset(61, 47)).toBe(false);
    expect(ladderReset(61, 70)).toBe(false);
  });
});

describe("handoff command", () => {
  it("starts a thread on the same workspace, provider, and place in the tree", () => {
    expect(
      handoffCommand(
        {
          id: "thr_self",
          providerId: "pi",
          environmentId: "env_work",
          parentThreadId: "thr_parent",
          sectionId: "sec_a",
        },
        {
          model: "claude-bridge/claude-opus-5-6",
          reasoningLevel: "high",
        },
      ),
    ).toBe(
      'bb thread spawn --provider pi --model claude-bridge/claude-opus-5-6 --reasoning-level high --environment env_work --parent-thread thr_parent --section sec_a --prompt "Continue from @thread:thr_self ..."',
    );
  });

  it("leaves a root thread's handoff a root thread", () => {
    expect(
      handoffCommand(
        {
          id: "thr_self",
          providerId: "pi",
          environmentId: "env_work",
          parentThreadId: null,
          sectionId: null,
        },
        { model: "neuralwatt/ergo", reasoningLevel: "medium" },
      ),
    ).toBe(
      'bb thread spawn --provider pi --model neuralwatt/ergo --reasoning-level medium --environment env_work --prompt "Continue from @thread:thr_self ..."',
    );
  });

  it("omits an environment the thread does not have", () => {
    expect(
      handoffCommand({
        id: "thr_self",
        providerId: "bb-harness",
        environmentId: null,
        parentThreadId: null,
        sectionId: null,
      }),
    ).toBe(
      'bb thread spawn --provider bb-harness --prompt "Continue from @thread:thr_self ..."',
    );
  });
});

describe("reminder text", () => {
  const usage = {
    percentUsed: 21.4,
    usedTokens: 218_000,
    windowTokens: 1_048_560,
    estimated: true,
    command:
      'bb thread spawn --provider pi --environment env_work --prompt "Continue from @thread:thr_self ..."',
  };

  it("states the usage and that the reminder is automated", () => {
    const text = nudgeText({ ...usage, rung: "plan" });
    expect(text).toContain("21% used");
    expect(text).toContain("218,000 of 1,048,560 tokens");
    expect(text).toContain("provider-estimated");
    expect(text).toContain("not a message from the user");
    expect(text).toContain("Keep a handoff in mind");
    expect(text).toContain(usage.command);
  });

  it("escalates with the rung and keeps the command in every rung", () => {
    const write = nudgeText({ ...usage, rung: "write" });
    expect(write).toContain("Write the handoff down now");
    expect(write).toContain("in one place only");
    expect(write).toContain("a short pointer to that file");
    expect(write).toContain("not both");
    expect(write).toContain(usage.command);
    const handoff = nudgeText({ ...usage, rung: "handoff" });
    expect(handoff).toContain("Hand off now");
    expect(handoff).toContain(usage.command);
    expect(handoff).toContain("bb thread compact --self");
  });
});
