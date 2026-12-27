export interface StatusCard {
  change: string;
  goal: string;
  verified: boolean | null;
  evidence: string;
}

const FIELD_LINE = /^\s*(change|goal|verified)\b[^:]*:\s*(.*)$/i;
const VERDICT = /^(yes|no)\b[\s.,:;–—-]*/i;

export function parseStatusCard(code: string): StatusCard {
  const fields = { change: "", goal: "", verified: "" };
  let current: keyof typeof fields | null = null;
  for (const line of code.split("\n")) {
    const match = FIELD_LINE.exec(line);
    if (match) {
      current = match[1]!.toLowerCase() as keyof typeof fields;
      fields[current] = match[2]!.trim();
    } else if (current !== null && line.trim() !== "") {
      fields[current] = `${fields[current]} ${line.trim()}`.trim();
    }
  }
  const verdict = VERDICT.exec(fields.verified);
  return {
    change: fields.change,
    goal: fields.goal,
    verified: verdict ? verdict[1]!.toLowerCase() === "yes" : null,
    evidence: verdict
      ? fields.verified.slice(verdict[0].length)
      : fields.verified,
  };
}

export function isCompleteStatusCard(card: StatusCard): boolean {
  return card.change !== "" && card.goal !== "" && card.verified !== null;
}
