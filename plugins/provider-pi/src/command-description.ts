const DESCRIPTION_LINE = /^[ \t]*#[ \t]+(\S.*?)[ \t]*$/u;
const MAX_DESCRIPTION_CHARS = 120;
const LEADING_BLANK_LINES = /^(?:[ \t]*\n)+/u;

export interface PiCommandDescription {
  command: string;
  description: string | null;
}

export function parsePiCommandDescription(
  command: string,
): PiCommandDescription {
  const newlineIndex = command.indexOf("\n");
  if (newlineIndex === -1) return { command, description: null };
  const match = DESCRIPTION_LINE.exec(command.slice(0, newlineIndex));
  if (match === null) return { command, description: null };
  const description = match[1] ?? "";
  if (description.length === 0 || description.length > MAX_DESCRIPTION_CHARS) {
    return { command, description: null };
  }
  const rest = command.slice(newlineIndex + 1).replace(LEADING_BLANK_LINES, "");
  return rest.trim().length === 0
    ? { command, description: null }
    : { command: rest, description };
}
