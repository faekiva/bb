import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  appendEntry,
  composeTags,
  mintShortId,
  nextEntryNumber,
  parseRequirementsDocument,
  planSlugFromPath,
  parseTagVocabulary,
  retireEntry,
  serializeDocument,
  slugify,
  unknownTags,
  updateEntry,
  type NewEntryDraft,
  type RequirementsDocument,
} from "./document.js";

const fixtureDir = fileURLToPath(new URL("./fixtures/", import.meta.url));

function fixture(name: string): string {
  return readFileSync(join(fixtureDir, name), "utf8");
}

const PATREON = fixture("patreon-watch-tracking.md");
const DURABLE = fixture("durable-sessions.md");
const STUB = fixture("prek-on-main.md");

const SMALL = `---
type: Requirements
title: "alpha"
---

# Alpha requirements

Prose before the entries.

\`\`\`gherkin
@draft @functional
Scenario: 01-first-thing — the first thing holds
  Given a starting state
  When the reader looks
  Then it holds
\`\`\`

\`\`\`gherkin
@technical @unimplemented
Scenario: 02-second-thing — the second thing holds
  Given a wrapped line that runs past the column budget of the
    surrounding paragraph
  Then it folds
\`\`\`

## Trailing prose

Kept as written.
`;

const DRAFT: NewEntryDraft = {
  slug: "a-new-thing",
  statement: "a new thing holds",
  kind: "functional",
  draft: true,
  unimplemented: false,
  steps: [
    { keyword: "Given", text: "a starting state" },
    { keyword: "When", text: "the reader looks" },
    { keyword: "Then", text: "it holds" },
  ],
};

function parse(markdown: string, planSlug: string): RequirementsDocument {
  return parseRequirementsDocument(markdown, planSlug);
}

function changedLines(before: string, after: string): string[] {
  const left = before.split("\n");
  const right = after.split("\n");
  return left.filter((line, index) => right[index] !== line);
}

describe("round trip", () => {
  it("reproduces a real document byte for byte", () => {
    expect(serializeDocument(parse(PATREON, "patreon-watch-tracking"))).toBe(
      PATREON,
    );
    expect(serializeDocument(parse(DURABLE, "durable-sessions"))).toBe(DURABLE);
    expect(serializeDocument(parse(STUB, "prek-on-main"))).toBe(STUB);
    expect(serializeDocument(parse(SMALL, "alpha"))).toBe(SMALL);
  });

  it("reproduces a document that uses CRLF line endings", () => {
    const crlf = SMALL.replace(/\n/g, "\r\n");
    expect(serializeDocument(parse(crlf, "alpha"))).toBe(crlf);
  });

  it("reproduces a document with no trailing newline", () => {
    const unterminated = SMALL.replace(/\n$/, "");
    expect(serializeDocument(parse(unterminated, "alpha"))).toBe(unterminated);
  });

  const corpusRoot = process.env.BB_REQUIREMENTS_CORPUS;

  it.skipIf(corpusRoot === undefined)(
    "reproduces every requirements.md in the corpus",
    () => {
      const root = corpusRoot ?? "";
      const files = readdirSync(root, { recursive: true, encoding: "utf8" })
        .filter((name) => name.endsWith("requirements.md"))
        .map((name) => join(root, name));
      expect(files.length).toBeGreaterThan(10);
      const failures: string[] = [];
      for (const file of files) {
        const markdown = readFileSync(file, "utf8");
        const doc = parse(markdown, planSlugFromPath(file));
        const problems = doc.issues.map(
          (issue) => `line ${issue.line}: ${issue.code} — ${issue.message}`,
        );
        if (problems.length > 0) failures.push(`${file}\n  ${problems.join("\n  ")}`);
        const again = serializeDocument(doc);
        if (again !== markdown) failures.push(`${file} did not round trip`);
      }
      expect(failures).toEqual([]);
    },
  );
});

describe("parse", () => {
  it("reads ids, tags and steps off a real document", () => {
    const doc = parse(PATREON, "patreon-watch-tracking");
    expect(doc.issues).toEqual([]);
    expect(doc.structured).toBe(true);
    expect(doc.entries).toHaveLength(5);
    const [first] = doc.entries;
    expect(first?.id).toBe(
      "patreon-watch-tracking/01-a-quiet-pass-probes-instead-of-walking",
    );
    expect(first?.number).toBe("01");
    expect(first?.baseNumber).toBe("01");
    expect(first?.slug).toBe("a-quiet-pass-probes-instead-of-walking");
    expect(first?.statement).toBe(
      "a pass with nothing new costs one small listing per campaign",
    );
    expect(first?.tags).toEqual(["@technical", "@draft"]);
    expect(first?.kind).toBe("technical");
    expect(first?.draft).toBe(true);
    expect(first?.unimplemented).toBe(false);
    expect(first?.retired).toBe(false);
    expect(first?.steps).toEqual([
      {
        keyword: "Given",
        text: "a campaign whose newest video posts are already items in the library",
      },
      { keyword: "When", text: "the half-hourly generator pass runs" },
      {
        keyword: "Then",
        text: "that campaign is answered with a single probe request and is not paged to the end of its cursor",
      },
      {
        keyword: "And",
        text: "the report counts it as probed and skipped, never as deep-walked",
      },
    ]);
  });

  it("reads a struck-through entry as retired and keeps its number", () => {
    const doc = parse(DURABLE, "durable-sessions");
    const retired = doc.entries.filter((entry) => entry.retired);
    expect(retired.map((entry) => entry.shortId)).toEqual([
      "01-postgres-storage-passes-conformance",
      "15-the-workspace-medium-is-proved-before-conversations-run-on-it",
      "27-substrate-runs-on-gaia",
      "35-a-shell-command-is-a-script-the-model-can-fix-and-rerun",
    ]);
    expect(retired[0]?.number).toBe("01");
    expect(retired[0]?.statement).toBe(
      "a session's records live in Postgres with the harness's own invariants",
    );
  });

  it("folds a soft-wrapped step into one line of text", () => {
    const doc = parse(SMALL, "alpha");
    expect(doc.entries[1]?.steps[0]).toEqual({
      keyword: "Given",
      text: "a wrapped line that runs past the column budget of the surrounding paragraph",
    });
  });

  it("keeps prose between entries as document text", () => {
    const doc = parse(SMALL, "alpha");
    expect(doc.parts.map((part) => part.kind)).toEqual([
      "text",
      "entry",
      "text",
      "entry",
      "text",
    ]);
    const first = doc.parts[0];
    expect(first?.kind === "text" ? first.text : "").toContain(
      "Prose before the entries.",
    );
  });

  it("reports unparseable markdown and refuses to structure it", () => {
    const broken = SMALL.replace(
      "Scenario: 01-first-thing — the first thing holds",
      "Scenario: the first thing holds",
    );
    const doc = parse(broken, "alpha");
    expect(doc.structured).toBe(false);
    expect(doc.issues.map((issue) => issue.code)).toEqual(["missing-id"]);
    expect(doc.issues[0]?.line).toBe(12);
    expect(doc.entries).toHaveLength(1);
    expect(serializeDocument(doc)).toBe(broken);
  });

  it("reports a scenario line that lacks its statement", () => {
    const broken = SMALL.replace(
      "Scenario: 02-second-thing — the second thing holds",
      "Scenario: 02-second-thing",
    );
    const doc = parse(broken, "alpha");
    expect(doc.issues.map((issue) => issue.code)).toEqual(["missing-statement"]);
    expect(doc.structured).toBe(false);
  });

  it("reports a duplicated id", () => {
    const broken = SMALL.replace("02-second-thing", "01-first-thing");
    const doc = parse(broken, "alpha");
    expect(doc.issues.map((issue) => issue.code)).toEqual(["duplicate-id"]);
  });

  it("reads the file's own tag table as its closed vocabulary", () => {
    const withTable = SMALL.replace(
      "Prose before the entries.",
      "**Tag vocabulary** (closed set)\n\n| tag | meaning |\n|---|---|\n| `@functional` / `@technical` / `@process` | kind |\n| `@draft` | unpromoted |\n| `@rule` | links a completed plan |\n",
    );
    expect(parseTagVocabulary(withTable)).toEqual([
      "@draft",
      "@functional",
      "@process",
      "@rule",
      "@technical",
    ]);
    const doc = parse(withTable, "alpha");
    expect(unknownTags(doc, doc.entries[0]?.tags ?? [])).toEqual([]);
    expect(unknownTags(doc, ["@functional", "@draft", "@retired"])).toEqual([
      "@retired",
    ]);
  });

  it("falls back to the closed vocabulary when the file has no tag table", () => {
    const doc = parse(SMALL, "alpha");
    expect(doc.vocabulary).toEqual([]);
    expect(unknownTags(doc, doc.entries[0]?.tags ?? [])).toEqual([]);
    expect(unknownTags(doc, ["@rule"])).toEqual(["@rule"]);
  });

  it("derives the plan slug from the file path", () => {
    expect(
      planSlugFromPath(".agents/plans/prek-on-main/requirements.md"),
    ).toBe("prek-on-main");
    expect(planSlugFromPath(".agents/plans/completed/x/requirements.md")).toBe(
      "x",
    );
    expect(planSlugFromPath("docs/notes.md")).toBe("");
  });
});

describe("numbering", () => {
  it("mints the next free number past the highest one in the file", () => {
    expect(nextEntryNumber(parse(PATREON, "patreon-watch-tracking"))).toBe(6);
    expect(nextEntryNumber(parse(DURABLE, "durable-sessions"))).toBe(36);
    expect(nextEntryNumber(parse(STUB, "prek-on-main"))).toBe(1);
  });

  it("never reuses a retired number", () => {
    const doc = parse(DURABLE, "durable-sessions");
    const retiredMax = doc.entries.at(-1);
    expect(retiredMax?.retired).toBe(true);
    expect(mintShortId(doc, "next").shortId).toBe("36-next");
  });

  it("pads a fresh number to two digits", () => {
    expect(mintShortId(parse(STUB, "prek-on-main"), "first").shortId).toBe(
      "01-first",
    );
  });

  it("refuses to renumber an existing entry", () => {
    const doc = parse(SMALL, "alpha");
    const next = parse(
      updateEntry(doc, "alpha/02-second-thing", {
        shortId: "07-second-thing",
      }),
      "alpha",
    );
    expect(next.entries[1]?.shortId).toBe("02-second-thing");
    expect(next.entries[1]?.number).toBe("02");
    expect(next.source).toBe(SMALL);
  });

  it("keeps the number when the slug changes", () => {
    const doc = parse(SMALL, "alpha");
    const next = parse(
      updateEntry(doc, "alpha/02-second-thing", {
        shortId: "02-a-renamed-thing",
      }),
      "alpha",
    );
    expect(next.entries[1]?.shortId).toBe("02-a-renamed-thing");
    expect(next.entries[1]?.number).toBe("02");
    expect(next.entries[1]?.slug).toBe("a-renamed-thing");
  });
});

describe("slugify", () => {
  it("turns a statement into a stable short slug", () => {
    expect(slugify("A pass with nothing new costs one small listing")).toBe(
      "a-pass-with-nothing-new-costs-one-small-listing",
    );
    expect(slugify("  Already–slugged_and  spaced  ")).toBe(
      "already-slugged-and-spaced",
    );
    expect(slugify("…")).toBe("");
  });

  it("cuts a long statement at a word boundary", () => {
    const slug = slugify(
      "a very long statement that keeps going well past any reasonable identifier length budget",
    );
    expect(slug.length).toBeLessThanOrEqual(48);
    expect(slug.endsWith("-")).toBe(false);
  });
});

describe("edit", () => {
  it("rewrites the statement line and nothing else", () => {
    const doc = parse(SMALL, "alpha");
    const next = updateEntry(doc, "alpha/01-first-thing", {
      statement: "the first thing still holds",
    });
    expect(changedLines(SMALL, next)).toEqual([
      "Scenario: 01-first-thing — the first thing holds",
    ]);
    expect(next).toContain(
      "Scenario: 01-first-thing — the first thing still holds",
    );
    const reparsed = parse(next, "alpha");
    expect(reparsed.entries[0]?.number).toBe("01");
    expect(reparsed.entries[0]?.slug).toBe("first-thing");
    expect(reparsed.entries[0]?.steps).toEqual(doc.entries[0]?.steps);
  });

  it("rewrites only the touched fence when tags change", () => {
    const doc = parse(SMALL, "alpha");
    const next = updateEntry(doc, "alpha/02-second-thing", {
      tags: composeTags("technical", false, false),
    });
    expect(changedLines(SMALL, next)).toEqual(["@technical @unimplemented"]);
    expect(next).toContain("\n@technical\nScenario: 02-second-thing");
  });

  it("replaces step text and leaves prose untouched", () => {
    const doc = parse(SMALL, "alpha");
    const steps = [
      { keyword: "Given", text: "a starting state" },
      { keyword: "When", text: "the reader looks twice" },
      { keyword: "Then", text: "it holds" },
    ];
    const next = updateEntry(doc, "alpha/01-first-thing", { steps });
    expect(changedLines(SMALL, next)).toEqual([
      "  When the reader looks",
    ]);
    expect(next.startsWith(doc.source.slice(0, doc.source.indexOf("```gherkin")))).toBe(
      true,
    );
    expect(next.endsWith(SMALL.slice(SMALL.indexOf("## Trailing prose")))).toBe(
      true,
    );
    expect(parse(next, "alpha").entries[0]?.steps).toEqual(steps);
  });

  it("collapses a wrapped step to one line when it is edited", () => {
    const doc = parse(SMALL, "alpha");
    const next = updateEntry(doc, "alpha/02-second-thing", {
      steps: [{ keyword: "Given", text: "a rewritten line" }, { keyword: "Then", text: "it folds" }],
    });
    expect(next).toContain("  Given a rewritten line\n  Then it folds\n");
    expect(parse(next, "alpha").structured).toBe(true);
  });

  it("keeps tags outside the closed vocabulary", () => {
    const tagged = SMALL.replace(
      "@technical @unimplemented",
      "@technical @unimplemented @rule",
    );
    const doc = parse(tagged, "alpha");
    const next = updateEntry(
      doc,
      "alpha/02-second-thing",
      {
        tags: composeTags(
          "technical",
          false,
          true,
          doc.entries[1]?.tags ?? [],
        ),
      },
    );
    expect(next).toBe(tagged);
  });

  it("ignores an id the document does not hold", () => {
    const doc = parse(SMALL, "alpha");
    expect(updateEntry(doc, "alpha/99-nothing", { statement: "x" })).toBe(SMALL);
  });
});

describe("retire", () => {
  it("strikes the id and the statement and records the reason", () => {
    const doc = parse(SMALL, "alpha");
    const next = retireEntry(
      doc,
      "alpha/01-first-thing",
      "the machinery it named is gone (2026-12-02).",
    );
    expect(next).toContain(
      "Scenario: ~~01-first-thing~~ — ~~the first thing holds~~",
    );
    expect(next).toContain("  Retired: the machinery it named is gone (2026-12-02).");
    expect(next).not.toContain("  Given a starting state");
    const reparsed = parse(next, "alpha");
    expect(reparsed.entries[0]?.retired).toBe(true);
    expect(reparsed.entries[0]?.number).toBe("01");
    expect(reparsed.entries[0]?.tags).toEqual(["@draft", "@functional"]);
    expect(reparsed.issues).toEqual([]);
  });

  it("keeps a retired number out of the next mint", () => {
    const doc = parse(SMALL, "alpha");
    const retired = parse(retireEntry(doc, "alpha/02-second-thing", "gone"), "alpha");
    expect(mintShortId(retired, "fresh").shortId).toBe("03-fresh");
  });
});

describe("add", () => {
  it("appends a fenced entry after the last one", () => {
    const doc = parse(SMALL, "alpha");
    const next = appendEntry(doc, DRAFT);
    expect(next).toContain("```gherkin\n@functional @draft\nScenario: 03-a-new-thing — a new thing holds\n  Given a starting state\n  When the reader looks\n  Then it holds\n```\n");
    const reparsed = parse(next, "alpha");
    expect(reparsed.issues).toEqual([]);
    expect(reparsed.entries).toHaveLength(3);
    expect(reparsed.entries[2]?.id).toBe("alpha/03-a-new-thing");
    expect(next.indexOf("Scenario: 03-a-new-thing")).toBeLessThan(
      next.indexOf("## Trailing prose"),
    );
  });

  it("separates the new block from its neighbours by one blank line", () => {
    const doc = parse(SMALL, "alpha");
    const next = appendEntry(doc, DRAFT);
    const lines = next.split("\n");
    const added = lines.indexOf("Scenario: 03-a-new-thing — a new thing holds");
    expect(lines[added + 4]).toBe("```");
    expect(lines[added + 5]).toBe("");
    expect(lines[added + 6]).toBe("## Trailing prose");
    expect(lines[added - 2]).toBe("```gherkin");
    expect(lines[added - 3]).toBe("");
    expect(lines[added - 4]).toBe("```");
  });

  it("starts the first entry of a stub document", () => {
    const doc = parse(STUB, "prek-on-main");
    expect(doc.entries).toEqual([]);
    const next = appendEntry(doc, DRAFT);
    const reparsed = parse(next, "prek-on-main");
    expect(reparsed.issues).toEqual([]);
    expect(reparsed.entries).toHaveLength(1);
    expect(reparsed.entries[0]?.id).toBe("prek-on-main/01-a-new-thing");
    expect(next.startsWith(STUB.replace(/\n$/, ""))).toBe(true);
  });

  it("copies the fence style of the document it lands in", () => {
    const indented = SMALL.replace(/^```gherkin$/gm, "  ```gherkin").replace(
      /^```$/gm,
      "  ```",
    );
    const doc = parse(indented, "alpha");
    const next = appendEntry(doc, DRAFT);
    expect(next).toContain("  ```gherkin\n@functional @draft\n");
  });

  it("keeps the kind and both state flags the caller chose", () => {
    const doc = parse(SMALL, "alpha");
    const next = appendEntry(doc, {
      ...DRAFT,
      kind: "process",
      draft: false,
      unimplemented: true,
    });
    expect(next).toContain("@process @unimplemented\nScenario: 03-a-new-thing");
  });
});
