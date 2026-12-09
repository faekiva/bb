import { describe, expect, it } from "vitest";
import {
  piRateLimitDeltas,
  rateLimitsFromUnifiedHeaders,
} from "./rate-limits.js";

const PREFIX = "anthropic-ratelimit-unified-";
const FIVE_HOUR_RESET = 1_796_857_200;
const SEVEN_DAY_RESET = 1_796_943_600;

function headers(entries: Record<string, string>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(entries).map(([name, value]) => [`${PREFIX}${name}`, value]),
  );
}

describe("rateLimitsFromUnifiedHeaders", () => {
  it("reports only the binding window when the plan window is exhausted", () => {
    const state = rateLimitsFromUnifiedHeaders(
      headers({
        status: "rejected",
        "representative-claim": "five_hour",
        reset: String(FIVE_HOUR_RESET),
        "5h-utilization": "1",
        "5h-reset": String(FIVE_HOUR_RESET),
        "7d-utilization": "0.42",
        "7d-reset": String(SEVEN_DAY_RESET),
      }),
    );

    expect(state).toMatchObject({
      providerId: "pi",
      status: "blocked",
      kind: "subscription-window",
      reachedReason: "five_hour",
      windows: [
        {
          providerKey: "five_hour",
          status: "blocked",
          resetsAtMs: FIVE_HOUR_RESET * 1_000,
        },
      ],
    });
  });

  it("reports every window the bridge still allows", () => {
    const state = rateLimitsFromUnifiedHeaders(
      headers({
        status: "allowed",
        "5h-utilization": "0.25",
        "5h-reset": String(FIVE_HOUR_RESET),
        "7d-utilization": "0.42",
        "7d-reset": String(SEVEN_DAY_RESET),
      }),
    );

    expect(state).toMatchObject({
      status: "allowed",
      kind: "subscription-window",
      reachedReason: null,
      windows: [
        {
          providerKey: "five_hour",
          status: "allowed",
          resetsAtMs: FIVE_HOUR_RESET * 1_000,
        },
        {
          providerKey: "seven_day",
          status: "allowed",
          resetsAtMs: SEVEN_DAY_RESET * 1_000,
        },
      ],
    });
  });

  it("names an exhausted extra-usage claim as credits", () => {
    const state = rateLimitsFromUnifiedHeaders(
      headers({
        status: "rejected",
        "representative-claim": "overage",
        "overage-status": "rejected",
        "overage-reset": String(FIVE_HOUR_RESET),
      }),
    );

    expect(state).toMatchObject({
      status: "blocked",
      kind: "credits",
      overageStatus: "rejected",
    });
  });

  it("ignores responses that carry no plan state", () => {
    expect(rateLimitsFromUnifiedHeaders({})).toBeNull();
    expect(
      rateLimitsFromUnifiedHeaders(
        headers({ "5h-utilization": "0.25", "5h-reset": "1" }),
      ),
    ).toBeNull();
  });
});

describe("piRateLimitDeltas", () => {
  it("turns a bridge channel message into a plan-state delta", () => {
    expect(
      piRateLimitDeltas(
        headers({
          status: "rejected",
          "representative-claim": "five_hour",
          "5h-reset": String(FIVE_HOUR_RESET),
        }),
      ),
    ).toEqual([
      {
        kind: "provider.rateLimits",
        rateLimits: {
          providerId: "pi",
          status: "blocked",
          kind: "subscription-window",
          windows: [
            {
              providerKey: "five_hour",
              label: "Five-hour limit",
              status: "blocked",
              resetsAtMs: FIVE_HOUR_RESET * 1_000,
            },
          ],
          reachedReason: "five_hour",
          overageStatus: null,
          overageReason: null,
        },
      },
    ]);
  });

  it("emits nothing for a response with no plan state", () => {
    expect(piRateLimitDeltas({ "content-type": "application/json" })).toEqual(
      [],
    );
    expect(piRateLimitDeltas(null)).toEqual([]);
  });
});
