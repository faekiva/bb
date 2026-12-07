import { parseJsonObject } from "../json.js";

export const CLAIM_VERDICTS = ["verified", "refuted", "inconclusive"] as const;
export type ClaimVerdictName = (typeof CLAIM_VERDICTS)[number];

export interface ClaimVerdict {
  verdict: ClaimVerdictName;
  evidence: string;
}

const MAX_EVIDENCE_CHARS = 400;

export function parseVerdict(raw: string): ClaimVerdict | undefined {
  const json = parseJsonObject(raw);
  if (json === undefined || typeof json !== "object" || json === null) {
    return undefined;
  }
  const record = json as Record<string, unknown>;
  const name =
    typeof record.verdict === "string"
      ? record.verdict.trim().toLowerCase()
      : undefined;
  if (!isVerdictName(name)) return undefined;
  const evidence =
    typeof record.evidence === "string" ? record.evidence.trim() : "";
  if (evidence === "") return undefined;
  return { verdict: name, evidence: clamp(evidence, MAX_EVIDENCE_CHARS) };
}

function isVerdictName(value: string | undefined): value is ClaimVerdictName {
  return CLAIM_VERDICTS.some((candidate) => candidate === value);
}

function clamp(text: string, limit: number): string {
  return text.length <= limit ? text : `${text.slice(0, limit - 1)}…`;
}
