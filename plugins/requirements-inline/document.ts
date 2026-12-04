export const KINDS = ["functional", "technical", "process"] as const;
export type Kind = (typeof KINDS)[number];

export const KIND_TAGS: readonly string[] = KINDS.map((kind) => `@${kind}`);
export const STATE_TAGS: readonly string[] = ["@draft", "@unimplemented"];
export const DEFAULT_VOCABULARY: readonly string[] = [
  ...KIND_TAGS,
  ...STATE_TAGS,
];
export const STEP_KEYWORDS: readonly string[] = [
  "Given",
  "When",
  "Then",
  "And",
  "But",
];

const SCENARIO_ID_RE = /^(\d+)([a-z]?)-([a-z0-9][a-z0-9-]*)$/;
const STEP_RE = /^(\s*)(Given|When|Then|And|But|\*)\s+(.*)$/;
const SCENARIO_RE = /^(\s*)Scenario:(\s+)(.*)$/;
const FENCE_OPEN_RE = /^(\s*)```[ \t]*gherkin[ \t]*$/;
const FENCE_CLOSE_RE = /^\s*```[ \t]*$/;
const TAG_RE = /@[a-z][a-z0-9-]*/g;
const SEPARATOR_RE = /^(\s*[—–]\s*)/;
const STATEMENT_SEP_RE = /[—–]/;

export type IssueCode =
  | "duplicate-id"
  | "malformed-fence"
  | "missing-id"
  | "missing-statement"
  | "no-scenario";

export interface ParseIssue {
  code: IssueCode;
  message: string;
  line: number;
}

export interface Line {
  text: string;
  eol: string;
}

export interface RequirementStep {
  keyword: string;
  text: string;
}

interface StepSegment {
  kind: "step";
  keyword: string;
  text: string;
  indent: string;
  lines: Line[];
  edited: boolean;
}

interface VerbatimSegment {
  kind: "verbatim";
  lines: Line[];
}

export type BodySegment = StepSegment | VerbatimSegment;

export interface ScenarioLine {
  line: Line;
  indent: string;
  gap: string;
  separator: string;
}

export interface RequirementEntry {
  id: string;
  shortId: string;
  planSlug: string;
  number: string;
  baseNumber: string;
  slug: string;
  statement: string;
  tags: string[];
  originalTags: string[];
  kind: Kind | null;
  draft: boolean;
  unimplemented: boolean;
  retired: boolean;
  steps: RequirementStep[];
  startLine: number;
  openFence: Line;
  tagLines: Line[];
  tagIndent: string;
  tagSeparator: string;
  scenario: ScenarioLine;
  closeFence: Line;
  body: BodySegment[];
  stepIndent: string;
  eol: string;
}

export type DocumentPart =
  | { kind: "text"; text: string }
  | { kind: "entry"; entry: RequirementEntry };

export interface EntryStyle {
  fence: string;
  fenceIndent: string;
  tagIndent: string;
  tagSeparator: string;
  scenarioIndent: string;
  stepIndent: string;
}

export interface RequirementsDocument {
  source: string;
  planSlug: string;
  eol: string;
  entries: RequirementEntry[];
  parts: DocumentPart[];
  vocabulary: string[];
  issues: ParseIssue[];
  style: EntryStyle;
  structured: boolean;
}

export interface EntryPatch {
  shortId?: string;
  statement?: string;
  tags?: readonly string[];
  steps?: readonly RequirementStep[];
}

export interface NewEntryDraft {
  slug: string;
  statement: string;
  kind: Kind;
  draft: boolean;
  unimplemented: boolean;
  steps: readonly RequirementStep[];
}

const DEFAULT_STYLE: EntryStyle = {
  fence: "```gherkin",
  fenceIndent: "",
  tagIndent: "",
  tagSeparator: " ",
  scenarioIndent: "",
  stepIndent: "  ",
};

export function splitLines(source: string): Line[] {
  const chunks = source.split("\n");
  const lines: Line[] = [];
  for (let index = 0; index < chunks.length; index += 1) {
    const chunk = chunks[index] ?? "";
    const isLast = index === chunks.length - 1;
    if (isLast && chunk === "") break;
    if (isLast) {
      lines.push({ text: chunk, eol: "" });
      continue;
    }
    if (chunk.endsWith("\r")) lines.push({ text: chunk.slice(0, -1), eol: "\r\n" });
    else lines.push({ text: chunk, eol: "\n" });
  }
  return lines;
}

export function joinLines(lines: readonly Line[]): string {
  return lines.map((line) => `${line.text}${line.eol}`).join("");
}

export function planSlugFromPath(path: string): string {
  const segments = path.split("/").filter((segment) => segment.length > 0);
  if (segments.length < 2) return "";
  const name = segments[segments.length - 1];
  if (name !== "requirements.md") return "";
  return segments[segments.length - 2] ?? "";
}

export function kindOfTags(tags: readonly string[]): Kind | null {
  for (const kind of KINDS) {
    if (tags.includes(`@${kind}`)) return kind;
  }
  return null;
}

export function unknownTags(
  doc: RequirementsDocument,
  tags: readonly string[],
): string[] {
  const vocabulary =
    doc.vocabulary.length > 0 ? doc.vocabulary : DEFAULT_VOCABULARY;
  return tags.filter((tag) => !vocabulary.includes(tag));
}

export function extraTags(tags: readonly string[]): string[] {
  return tags.filter(
    (tag) => !KIND_TAGS.includes(tag) && !STATE_TAGS.includes(tag),
  );
}

export function composeTags(
  kind: Kind,
  draft: boolean,
  unimplemented: boolean,
  extra: readonly string[] = [],
): string[] {
  const tags: string[] = [`@${kind}`];
  if (draft) tags.push("@draft");
  if (unimplemented) tags.push("@unimplemented");
  for (const tag of extra) {
    if (!tags.includes(tag)) tags.push(tag);
  }
  return tags;
}

export function slugify(text: string): string {
  const slug = text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (slug.length <= 48) return slug;
  const cut = slug.slice(0, 48);
  const boundary = cut.lastIndexOf("-");
  const kept = boundary > 24 ? cut.slice(0, boundary) : cut;
  return kept.replace(/-+$/g, "");
}

export function parseTagVocabulary(markdown: string): string[] {
  const anchor = markdown.indexOf("**Tag vocabulary**");
  if (anchor < 0) return [];
  const tags = new Set<string>();
  for (const line of markdown.slice(anchor).split("\n")) {
    if (!line.trim().startsWith("|")) {
      if (tags.size > 0) break;
      continue;
    }
    const firstCell = line.split("|")[1] ?? "";
    for (const match of firstCell.matchAll(TAG_RE)) tags.add(match[0]);
  }
  return [...tags].sort();
}

function isStructuralLine(trimmed: string): boolean {
  return (
    trimmed === "" ||
    trimmed.startsWith("@") ||
    trimmed.startsWith("#") ||
    trimmed.startsWith("|") ||
    trimmed.startsWith('"""') ||
    trimmed.startsWith("```") ||
    /^(Feature|Rule|Scenario Outline|Scenario|Background|Examples):/.test(
      trimmed,
    ) ||
    /^(Given|When|Then|And|But|\*)(\s|$)/.test(trimmed)
  );
}

function bodySegments(lines: readonly Line[]): BodySegment[] {
  const segments: BodySegment[] = [];
  for (const line of lines) {
    const step = STEP_RE.exec(line.text);
    if (step !== null) {
      segments.push({
        kind: "step",
        keyword: step[2] ?? "",
        text: (step[3] ?? "").trim(),
        indent: step[1] ?? "",
        lines: [line],
        edited: false,
      });
      continue;
    }
    const trimmed = line.text.trim();
    const previous = segments[segments.length - 1];
    if (
      previous !== undefined &&
      previous.kind === "step" &&
      !isStructuralLine(trimmed)
    ) {
      previous.lines.push(line);
      previous.text = `${previous.text} ${trimmed}`;
      continue;
    }
    if (previous !== undefined && previous.kind === "verbatim") {
      previous.lines.push(line);
      continue;
    }
    segments.push({ kind: "verbatim", lines: [line] });
  }
  return segments;
}

function segmentLines(segment: BodySegment, eol: string): Line[] {
  if (segment.kind === "verbatim" || !segment.edited) return segment.lines;
  return [
    {
      text: `${segment.indent}${segment.keyword} ${segment.text}`,
      eol: segment.lines[0]?.eol ?? eol,
    },
  ];
}

function scenarioLine(entry: RequirementEntry): Line {
  const idText = entry.retired ? `~~${entry.shortId}~~` : entry.shortId;
  const text = entry.retired ? `~~${entry.statement}~~` : entry.statement;
  return {
    text: `${entry.scenario.indent}Scenario:${entry.scenario.gap}${idText}${entry.scenario.separator}${text}`,
    eol: entry.scenario.line.eol,
  };
}

function firstStepIndent(lines: readonly Line[]): string | null {
  for (const line of lines) {
    const step = STEP_RE.exec(line.text);
    if (step !== null) return step[1] ?? "";
  }
  return null;
}

export function serializeEntry(entry: RequirementEntry): string {
  const lines: Line[] = [entry.openFence];
  const tagsUnchanged =
    entry.tags.length === entry.originalTags.length &&
    entry.tags.every((tag) => entry.originalTags.includes(tag));
  if (entry.tags.length > 0) {
    if (tagsUnchanged && entry.tagLines.length > 0) {
      lines.push(...entry.tagLines);
    } else {
      lines.push({
        text: `${entry.tagIndent}${entry.tags.join(entry.tagSeparator)}`,
        eol: entry.scenario.line.eol || entry.eol,
      });
    }
  }
  lines.push(scenarioLine(entry));
  for (const segment of entry.body) {
    lines.push(...segmentLines(segment, entry.eol));
  }
  lines.push(entry.closeFence);
  return joinLines(lines);
}

export function serializeDocument(doc: RequirementsDocument): string {
  return doc.parts
    .map((part) =>
      part.kind === "text" ? part.text : serializeEntry(part.entry),
    )
    .join("");
}

interface ParsedBlock {
  entry: RequirementEntry;
  issue: null;
}

interface RejectedBlock {
  entry: null;
  issue: ParseIssue;
}

function parseBlock(
  lines: readonly Line[],
  planSlug: string,
  startLine: number,
): ParsedBlock | RejectedBlock {
  const openFence = lines[0];
  const closeFence = lines[lines.length - 1];
  if (openFence === undefined || closeFence === undefined) {
    return {
      entry: null,
      issue: {
        code: "malformed-fence",
        message: "a gherkin fence has no closing fence",
        line: startLine,
      },
    };
  }
  const inner = lines.slice(1, -1);
  const scenarioIndex = inner.findIndex(
    (line) => SCENARIO_RE.test(line.text),
  );
  if (scenarioIndex < 0) {
    return {
      entry: null,
      issue: {
        code: "no-scenario",
        message: "a gherkin block has no Scenario line",
        line: startLine,
      },
    };
  }
  const scenarioSource = inner[scenarioIndex];
  const scenarioMatch =
    scenarioSource === undefined ? null : SCENARIO_RE.exec(scenarioSource.text);
  if (scenarioSource === undefined || scenarioMatch === null) {
    return {
      entry: null,
      issue: {
        code: "no-scenario",
        message: "a gherkin block has no Scenario line",
        line: startLine,
      },
    };
  }
  const rawName = scenarioMatch[3] ?? "";
  const lineNumber = startLine + 1 + scenarioIndex;
  const retired = rawName.includes("~~");
  const cleaned = rawName.replace(/~~/g, "").trim();
  const shortId = cleaned.split(/\s+/)[0] ?? "";
  const idMatch = SCENARIO_ID_RE.exec(shortId);
  if (idMatch === null) {
    return {
      entry: null,
      issue: {
        code: "missing-id",
        message: `scenario line lacks a valid <NN>-<slug> id: "${rawName}"`,
        line: lineNumber,
      },
    };
  }
  const rest = cleaned.slice(shortId.length);
  const separatorMatch = SEPARATOR_RE.exec(rest);
  const separator = separatorMatch === null ? "" : (separatorMatch[1] ?? "");
  const statement = rest.slice(separator.length).trim();
  if (statement.length === 0 || !STATEMENT_SEP_RE.test(rawName)) {
    return {
      entry: null,
      issue: {
        code: "missing-statement",
        message: `scenario line has no "— <statement>" after its id: "${rawName}"`,
        line: lineNumber,
      },
    };
  }
  const tagLines = inner.slice(0, scenarioIndex);
  const tagIndent = tagLines[0]?.text.match(/^\s*/)?.[0] ?? "";
  const tagMatch = /^\s*@\S+([\s,]+)@\S+/.exec(tagLines[0]?.text ?? "");
  const tagSeparator = tagMatch?.[1] ?? " ";
  const tags = tagLines.flatMap((line) => line.text.match(TAG_RE) ?? []);
  const body = bodySegments(inner.slice(scenarioIndex + 1));
  const stepIndent =
    firstStepIndent(inner.slice(scenarioIndex + 1)) ?? "  ";
  const eol = openFence.eol || closeFence.eol || "\n";
  const number = `${idMatch[1] ?? ""}${idMatch[2] ?? ""}`;
  return {
    issue: null,
    entry: {
      id: planSlug.length > 0 ? `${planSlug}/${shortId}` : shortId,
      shortId,
      planSlug,
      number,
      baseNumber: idMatch[1] ?? "",
      slug: idMatch[3] ?? "",
      statement,
      tags,
      originalTags: [...tags],
      kind: kindOfTags(tags),
      draft: tags.includes("@draft"),
      unimplemented: tags.includes("@unimplemented"),
      retired,
      steps: body
        .filter((segment): segment is StepSegment => segment.kind === "step")
        .map((segment) => ({ keyword: segment.keyword, text: segment.text })),
      startLine,
      openFence,
      tagLines,
      tagIndent,
      tagSeparator,
      scenario: {
        line: scenarioSource,
        indent: scenarioMatch[1] ?? "",
        gap: scenarioMatch[2] ?? " ",
        separator,
      },
      closeFence,
      body,
      stepIndent,
      eol,
    },
  };
}

function styleFrom(entry: RequirementEntry | undefined): EntryStyle {
  if (entry === undefined) return DEFAULT_STYLE;
  return {
    fence: entry.openFence.text.trim(),
    fenceIndent: /^\s*/.exec(entry.openFence.text)?.[0] ?? "",
    tagIndent: entry.tagIndent,
    tagSeparator: entry.tagSeparator,
    scenarioIndent: entry.scenario.indent,
    stepIndent: entry.stepIndent,
  };
}

export function parseRequirementsDocument(
  markdown: string,
  planSlug: string,
): RequirementsDocument {
  const lines = splitLines(markdown);
  const eol = lines.find((line) => line.eol.length > 0)?.eol ?? "\n";
  const parts: DocumentPart[] = [];
  const entries: RequirementEntry[] = [];
  const issues: ParseIssue[] = [];
  let buffer: Line[] = [];

  const flush = () => {
    if (buffer.length === 0) return;
    parts.push({ kind: "text", text: joinLines(buffer) });
    buffer = [];
  };

  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    if (line === undefined) break;
    if (!FENCE_OPEN_RE.test(line.text)) {
      buffer.push(line);
      index += 1;
      continue;
    }
    let closeIndex = index + 1;
    while (closeIndex < lines.length) {
      const candidate = lines[closeIndex];
      if (candidate !== undefined && FENCE_CLOSE_RE.test(candidate.text)) break;
      closeIndex += 1;
    }
    if (closeIndex >= lines.length) {
      issues.push({
        code: "malformed-fence",
        message: "a gherkin fence has no closing fence",
        line: index + 1,
      });
      buffer.push(line);
      index += 1;
      continue;
    }
    const blockLines = lines.slice(index, closeIndex + 1);
    const parsed = parseBlock(blockLines, planSlug, index + 1);
    if (parsed.entry === null) {
      issues.push(parsed.issue);
      buffer.push(...blockLines);
      index = closeIndex + 1;
      continue;
    }
    flush();
    parts.push({ kind: "entry", entry: parsed.entry });
    entries.push(parsed.entry);
    index = closeIndex + 1;
  }
  flush();

  const seen = new Set<string>();
  for (const entry of entries) {
    if (seen.has(entry.id)) {
      issues.push({
        code: "duplicate-id",
        message: `scenario id ${entry.id} is declared more than once`,
        line: entry.startLine,
      });
    }
    seen.add(entry.id);
  }
  issues.sort((left, right) => left.line - right.line);

  const vocabulary = parseTagVocabulary(markdown);
  return {
    source: markdown,
    planSlug,
    eol,
    entries,
    parts,
    vocabulary,
    issues,
    style: styleFrom(entries[entries.length - 1]),
    structured: issues.length === 0,
  };
}

export function nextEntryNumber(doc: RequirementsDocument): number {
  return (
    doc.entries.reduce(
      (highest, entry) => Math.max(highest, Number(entry.baseNumber)),
      0,
    ) + 1
  );
}

export function formatEntryNumber(value: number): string {
  return String(value).padStart(2, "0");
}

export function mintShortId(
  doc: RequirementsDocument,
  slug: string,
): { shortId: string; slug: string } {
  const normalized = slugify(slug);
  const finalSlug = normalized.length > 0 ? normalized : "entry";
  return {
    shortId: `${formatEntryNumber(nextEntryNumber(doc))}-${finalSlug}`,
    slug: finalSlug,
  };
}

function buildEntry(
  doc: RequirementsDocument,
  draft: NewEntryDraft,
): RequirementEntry {
  const style = doc.style;
  const { shortId, slug } = mintShortId(doc, draft.slug);
  const eol = doc.eol;
  const tags = composeTags(draft.kind, draft.draft, draft.unimplemented);
  const stepIndent = style.stepIndent;
  const steps = draft.steps
    .filter((step) => step.text.trim().length > 0)
    .map((step) => ({ keyword: step.keyword, text: step.text.trim() }));
  const body: BodySegment[] = steps.map((step) => ({
    kind: "step",
    keyword: step.keyword,
    text: step.text,
    indent: stepIndent,
    lines: [{ text: `${stepIndent}${step.keyword} ${step.text}`, eol }],
    edited: true,
  }));
  const shortIdToken = shortId;
  const numberMatch = SCENARIO_ID_RE.exec(shortIdToken);
  return {
    id: doc.planSlug.length > 0 ? `${doc.planSlug}/${shortIdToken}` : shortIdToken,
    shortId: shortIdToken,
    planSlug: doc.planSlug,
    number: `${numberMatch?.[1] ?? ""}${numberMatch?.[2] ?? ""}`,
    baseNumber: numberMatch?.[1] ?? "",
    slug,
    statement: draft.statement.trim(),
    tags,
    originalTags: [],
    kind: draft.kind,
    draft: draft.draft,
    unimplemented: draft.unimplemented,
    retired: false,
    steps,
    startLine: 0,
    openFence: { text: `${style.fenceIndent}${style.fence}`, eol },
    tagLines: [],
    tagIndent: style.tagIndent,
    tagSeparator: style.tagSeparator,
    scenario: {
      line: { text: "", eol },
      indent: style.scenarioIndent,
      gap: " ",
      separator: " — ",
    },
    closeFence: { text: `${style.fenceIndent}\`\`\``, eol },
    body,
    stepIndent,
    eol,
  };
}

export function appendEntry(
  doc: RequirementsDocument,
  draft: NewEntryDraft,
): string {
  const entry = buildEntry(doc, draft);
  const parts = [...doc.parts];
  let lastEntry = -1;
  for (let index = 0; index < parts.length; index += 1) {
    if (parts[index]?.kind === "entry") lastEntry = index;
  }
  if (lastEntry >= 0) {
    parts.splice(lastEntry + 1, 0, { kind: "text", text: doc.eol }, {
      kind: "entry",
      entry,
    });
  } else {
    const tail = parts[parts.length - 1];
    if (tail !== undefined && tail.kind === "text" && !tail.text.endsWith(doc.eol)) {
      parts[parts.length - 1] = { kind: "text", text: `${tail.text}${doc.eol}` };
    }
    parts.push({ kind: "text", text: doc.eol }, { kind: "entry", entry });
  }
  return serializeDocument({ ...doc, parts, entries: [...doc.entries, entry] });
}

function rebuildBody(
  entry: RequirementEntry,
  steps: readonly RequirementStep[],
): BodySegment[] {
  const out: BodySegment[] = [];
  let cursor = 0;
  for (const segment of entry.body) {
    if (segment.kind === "verbatim") {
      out.push(segment);
      continue;
    }
    const next = steps[cursor];
    cursor += 1;
    if (next === undefined) continue;
    out.push(stepSegment(entry, next, segment));
  }
  if (cursor < steps.length) {
    const extra = steps
      .slice(cursor)
      .map((step) => stepSegment(entry, step, undefined));
    let insertAt = -1;
    for (let index = 0; index < out.length; index += 1) {
      if (out[index]?.kind === "step") insertAt = index;
    }
    if (insertAt < 0) out.push(...extra);
    else out.splice(insertAt + 1, 0, ...extra);
  }
  return out;
}

function stepSegment(
  entry: RequirementEntry,
  step: RequirementStep,
  previous: StepSegment | undefined,
): StepSegment {
  const text = step.text.trim();
  if (
    previous !== undefined &&
    previous.keyword === step.keyword &&
    previous.text === text
  ) {
    return { ...previous, text };
  }
  return {
    kind: "step",
    keyword: step.keyword,
    text,
    indent: previous?.indent ?? entry.stepIndent,
    lines: [
      {
        text: `${previous?.indent ?? entry.stepIndent}${step.keyword} ${text}`,
        eol: previous?.lines[0]?.eol ?? entry.eol,
      },
    ],
    edited: true,
  };
}

function replaceEntry(
  doc: RequirementsDocument,
  id: string,
  next: RequirementEntry,
): string {
  const parts = doc.parts.map((part) =>
    part.kind === "entry" && part.entry.id === id
      ? { kind: "entry" as const, entry: next }
      : part,
  );
  return serializeDocument({ ...doc, parts });
}

function patchedEntry(
  entry: RequirementEntry,
  patch: EntryPatch,
): RequirementEntry {
  const next: RequirementEntry = { ...entry };
  if (patch.shortId !== undefined) {
    const match = SCENARIO_ID_RE.exec(patch.shortId);
    const salvage = slugify(patch.shortId.replace(/^\d+[a-z]?-/, ""));
    const slug = match?.[3] ?? (salvage.length > 0 ? salvage : entry.slug);
    const shortId = `${entry.number}-${slug}`;
    next.shortId = shortId;
    next.slug = slug;
    next.id =
      entry.planSlug.length > 0
        ? `${entry.planSlug}/${shortId}`
        : shortId;
  }
  if (patch.statement !== undefined) next.statement = patch.statement.trim();
  if (patch.tags !== undefined) {
    next.tags = [...patch.tags];
    next.kind = kindOfTags(next.tags);
    next.draft = next.tags.includes("@draft");
    next.unimplemented = next.tags.includes("@unimplemented");
  }
  if (patch.steps !== undefined) {
    const steps = patch.steps
      .map((step) => ({ keyword: step.keyword, text: step.text.trim() }))
      .filter((step) => step.text.length > 0);
    next.body = rebuildBody(entry, steps);
    next.steps = steps;
  }
  return next;
}

export function updateEntry(
  doc: RequirementsDocument,
  id: string,
  patch: EntryPatch,
): string {
  const entry = doc.entries.find((candidate) => candidate.id === id);
  if (entry === undefined) return doc.source;
  return replaceEntry(doc, id, patchedEntry(entry, patch));
}

export function retireEntry(
  doc: RequirementsDocument,
  id: string,
  reason: string,
): string {
  const entry = doc.entries.find((candidate) => candidate.id === id);
  if (entry === undefined) return doc.source;
  const text = reason.trim();
  const body: BodySegment[] =
    text.length === 0
      ? []
      : [
          {
            kind: "verbatim",
            lines: [{ text: `${entry.stepIndent}Retired: ${text}`, eol: entry.eol }],
          },
        ];
  const retired: RequirementEntry = { ...entry, retired: true, body };
  const parts = doc.parts.map((part) =>
    part.kind === "entry" && part.entry.id === id
      ? { kind: "entry" as const, entry: retired }
      : part,
  );
  return serializeDocument({ ...doc, parts });
}
