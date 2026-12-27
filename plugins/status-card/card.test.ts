import { describe, expect, it } from "vitest";
import { isCompleteStatusCard, parseStatusCard } from "./card.js";

describe("parseStatusCard", () => {
  it("reads the three fields and splits the verdict from its evidence", () => {
    expect(
      parseStatusCard(
        "Change: New page loads hidden (#773)\nGoal: No more white flashes\nVerified: No. Clean in a local test: not on the real screen",
      ),
    ).toEqual({
      change: "New page loads hidden (#773)",
      goal: "No more white flashes",
      verified: false,
      evidence: "Clean in a local test: not on the real screen",
    });
  });

  it("accepts the long labels, wrapped lines and a dash after the verdict", () => {
    const card = parseStatusCard(
      "Change made: Moved the\n  timer\nGoal of change: Fewer pings\nVerified to accomplish goal?: YES — watched it for an hour",
    );
    expect(card).toEqual({
      change: "Moved the timer",
      goal: "Fewer pings",
      verified: true,
      evidence: "watched it for an hour",
    });
    expect(isCompleteStatusCard(card)).toBe(true);
  });

  it.each([
    ["no verdict", "Change: a\nGoal: b\nVerified: Mostly"],
    ["a word that only starts like a verdict", "Change: a\nGoal: b\nVerified: Nothing checked"],
    ["no goal", "Change: a\nVerified: Yes. c"],
    ["other text", "hello"],
  ])("is incomplete with %s", (_label, code) => {
    expect(isCompleteStatusCard(parseStatusCard(code))).toBe(false);
  });
});
