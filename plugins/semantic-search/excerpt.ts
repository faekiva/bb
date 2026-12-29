const EXCERPT_LENGTH = 240;
const LEAD_LENGTH = 60;
const SESSION_HEADER =
  /^\[Session: [\s\S]*? \| \d{4}-\d{2}-\d{2} \| [^\]\n]*\]\s*/;
const COMMON_WORDS = new Set(
  "a an and are as at be by did do for from how i in is it my of on or that the this to was what when where which who why with".split(
    " ",
  ),
);

function plain(text: string): string {
  return text
    .replace(/<\/?thinking>/g, " ")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*`#|]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function spokenParts(chunk: string): string[] {
  const body = chunk
    .replace(SESSION_HEADER, "")
    .replace(/^\[(?:Response|Summary)\]\s*/, "")
    .replace(/\n\[Tool calls\]\n[\s\S]*$/, "");
  const answer = body.search(/(?:^|\n)Assistant: /);
  const parts =
    answer === -1
      ? [body]
      : [
          body.slice(answer).replace(/^\s*Assistant: /, ""),
          body.slice(0, answer),
        ];
  return parts
    .map((part) => plain(part.replace(/^User: /, "")))
    .filter((part) => part !== "");
}

function queryWords(query: string): string[] {
  return [
    ...new Set(query.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? []),
  ].filter((word) => !COMMON_WORDS.has(word));
}

function bestStart(text: string, words: readonly string[]) {
  const lower = text.toLowerCase();
  let best = { start: 0, words: 0 };
  for (const word of words) {
    for (
      let at = lower.indexOf(word);
      at !== -1;
      at = lower.indexOf(word, at + word.length)
    ) {
      const start = Math.max(0, at - LEAD_LENGTH);
      const shown = lower.slice(start, start + EXCERPT_LENGTH);
      const found = words.filter((other) => shown.includes(other)).length;
      if (found > best.words) best = { start, words: found };
    }
  }
  return best;
}

export function excerptOf(chunk: string, query: string): string {
  const words = queryWords(query);
  const [first, ...others] = spokenParts(chunk).map((text) => ({
    text,
    ...bestStart(text, words),
  }));
  if (first === undefined) return "";
  const { text, start } = others.reduce(
    (best, part) => (part.words > best.words ? part : best),
    first,
  );
  const from = start === 0 ? 0 : text.indexOf(" ", start) + 1;
  const rest = text.slice(from);
  const characters = [...rest];
  const shown =
    characters.length <= EXCERPT_LENGTH
      ? rest
      : `${characters
          .slice(0, EXCERPT_LENGTH)
          .join("")
          .replace(/\s+\S*$/, "")}…`;
  return `${from === 0 ? "" : "…"}${shown}`;
}
