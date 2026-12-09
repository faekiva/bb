import type {
  ProviderRateLimitState,
  ThreadDelta,
} from "@get-bb/plugin-sdk/provider-bridge";

const HEADER_PREFIX = "anthropic-ratelimit-unified-";

const WINDOW_ABBREVIATIONS: Readonly<Record<string, string>> = {
  five_hour: "5h",
  seven_day: "7d",
  seven_day_overage_included: "7d_oi",
  overage: "overage",
};

const WINDOW_LABELS: Readonly<Record<string, string>> = {
  five_hour: "Five-hour limit",
  seven_day: "Seven-day limit",
  seven_day_overage_included: "Seven-day limit (overage included)",
  overage: "Extra usage",
};

type LimitStatus = ProviderRateLimitState["status"];

function normalizeStatus(value: string | undefined): LimitStatus | null {
  switch (value) {
    case "allowed":
      return "allowed";
    case "allowed_warning":
      return "warning";
    case "rejected":
      return "blocked";
    case "unavailable":
      return "unknown";
    default:
      return null;
  }
}

function normalizeOverageStatus(
  value: string | undefined,
): ProviderRateLimitState["overageStatus"] {
  switch (value) {
    case "allowed":
      return "allowed";
    case "allowed_warning":
      return "warning";
    case "rejected":
      return "rejected";
    case "unavailable":
      return "unavailable";
    default:
      return null;
  }
}

function resetAtMs(value: string | undefined): number | null {
  if (value === undefined || value.trim() === "") return null;
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return null;
  return Math.round(numeric < 1_000_000_000_000 ? numeric * 1_000 : numeric);
}

function lowerCaseHeaders(
  headers: Record<string, unknown>,
): Map<string, string> {
  const lowered = new Map<string, string>();
  for (const [name, value] of Object.entries(headers)) {
    if (typeof value !== "string") continue;
    lowered.set(name.toLowerCase(), value);
  }
  return lowered;
}

function labelFor(providerKey: string): string {
  return WINDOW_LABELS[providerKey] ?? providerKey;
}

function windowAbbreviation(providerKey: string): string {
  return WINDOW_ABBREVIATIONS[providerKey] ?? providerKey;
}

export function rateLimitsFromUnifiedHeaders(
  headers: Record<string, unknown>,
): ProviderRateLimitState | null {
  const lowered = lowerCaseHeaders(headers);
  const header = (name: string): string | undefined =>
    lowered.get(`${HEADER_PREFIX}${name}`);

  const status = normalizeStatus(header("status"));
  if (status === null) return null;

  const claim = header("representative-claim") ?? null;
  const windows: ProviderRateLimitState["windows"] = [];
  if (status === "blocked") {
    if (claim !== null) {
      const abbreviation = windowAbbreviation(claim);
      windows.push({
        providerKey: claim,
        label: labelFor(claim),
        status,
        resetsAtMs:
          resetAtMs(lowered.get(`${HEADER_PREFIX}${abbreviation}-reset`)) ??
          resetAtMs(header("reset")),
      });
    }
  } else {
    for (const providerKey of Object.keys(WINDOW_ABBREVIATIONS)) {
      const abbreviation = windowAbbreviation(providerKey);
      const resetsAtMs = resetAtMs(
        lowered.get(`${HEADER_PREFIX}${abbreviation}-reset`),
      );
      const reported = lowered.has(
        `${HEADER_PREFIX}${abbreviation}-utilization`,
      );
      if (resetsAtMs === null && !reported) continue;
      windows.push({
        providerKey,
        label: labelFor(providerKey),
        status,
        resetsAtMs,
      });
    }
  }

  return {
    providerId: "pi",
    status,
    kind:
      claim === "overage"
        ? "credits"
        : windows.length === 0
          ? "unknown"
          : "subscription-window",
    windows,
    reachedReason: status === "blocked" ? (claim ?? "rate_limit_rejected") : null,
    overageStatus: normalizeOverageStatus(header("overage-status")),
    overageReason: null,
  };
}

export function piRateLimitDeltas(headers: unknown): ThreadDelta[] {
  if (typeof headers !== "object" || headers === null || Array.isArray(headers))
    return [];
  const rateLimits = rateLimitsFromUnifiedHeaders(
    headers as Record<string, unknown>,
  );
  return rateLimits === null
    ? []
    : [{ kind: "provider.rateLimits", rateLimits }];
}
