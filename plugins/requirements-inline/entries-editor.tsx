import { useMemo, useState } from "react";
import { Checkbox } from "@/components/ui/checkbox";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import {
  KINDS,
  STEP_KEYWORDS,
  appendEntry,
  composeTags,
  extraTags,
  formatEntryNumber,
  nextEntryNumber,
  parseRequirementsDocument,
  retireEntry,
  slugify,
  unknownTags,
  updateEntry,
  type Kind,
  type RequirementEntry,
  type RequirementStep,
} from "./document.js";

export const CHIP_CLASS =
  "inline-flex min-w-0 max-w-full items-center gap-1 rounded border px-1.5 py-0.5 text-2xs font-mono";
export const ACTION_CLASS =
  "inline-flex h-6 items-center rounded-md px-2 text-xs font-medium transition-colors focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50";
const FIELD_CLASS =
  "h-6 rounded-md border border-input bg-transparent px-1 text-xs text-foreground focus-visible:border-ring focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring";
const MUTED_ACTION_CLASS = cn(
  ACTION_CLASS,
  "text-muted-foreground hover:bg-state-hover hover:text-foreground",
);
const PRIMARY_ACTION_CLASS = cn(
  ACTION_CLASS,
  "bg-surface-selected text-foreground hover:bg-state-hover",
);

export interface EntryInput {
  slug: string;
  statement: string;
  kind: Kind;
  draft: boolean;
  unimplemented: boolean;
  steps: RequirementStep[];
}

interface FormInitial {
  slug: string;
  statement: string;
  kind: Kind | "";
  draft: boolean;
  unimplemented: boolean;
  steps: RequirementStep[];
}

interface Panel {
  kind: "add" | "edit" | "retire";
  id: string;
}

interface StructuredEditorProps {
  text: string;
  planSlug: string;
  onChange: (text: string) => void;
}

function proseLines(text: string): string[] {
  return text.replace(/\n+$/, "").split("\n");
}

function proseLabel(text: string): string {
  const first =
    proseLines(text)
      .find((line) => line.trim().length > 0)
      ?.trim() ?? "";
  if (first.startsWith("---")) return "Frontmatter";
  if (first.startsWith("#")) {
    return first.replace(/^#+\s*/, "").slice(0, 60);
  }
  return first.slice(0, 60);
}

function ProseBlock({ text }: { text: string }) {
  const [isOpen, setIsOpen] = useState(false);
  const count = proseLines(text).length;
  return (
    <div className="rounded-md border border-border-hairline">
      <button
        type="button"
        aria-expanded={isOpen}
        aria-label={`${isOpen ? "Hide" : "Show"} text the editor does not model`}
        onClick={() => {
          setIsOpen((current) => !current);
        }}
        className="flex w-full min-w-0 items-center gap-1.5 px-2 py-1 text-left text-2xs text-muted-foreground hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
      >
        <Icon
          name={isOpen ? "ChevronDown" : "ChevronRight"}
          className="size-3 shrink-0"
        />
        <span className="shrink-0">Read-only</span>
        <span className="shrink-0 text-subtle-foreground">
          {count === 1 ? "1 line" : `${count} lines`}
        </span>
        <span className="min-w-0 truncate">{proseLabel(text)}</span>
      </button>
      {isOpen ? (
        <pre className="max-h-56 overflow-auto border-t border-border-hairline px-2 py-1.5 font-mono text-2xs whitespace-pre-wrap text-muted-foreground">
          {text.replace(/\n+$/, "")}
        </pre>
      ) : null}
    </div>
  );
}

function TagChip({ tag }: { tag: string }) {
  return (
    <span
      className={cn(
        CHIP_CLASS,
        "border-border-hairline text-muted-foreground",
      )}
    >
      {tag}
    </span>
  );
}

function EntrySummary({
  entry,
  outsideVocabulary,
  onEdit,
  onRetire,
}: {
  entry: RequirementEntry;
  outsideVocabulary: string[];
  onEdit: () => void;
  onRetire: () => void;
}) {
  return (
    <div className="flex flex-col gap-1">
      <div className="flex min-w-0 items-center gap-1.5">
        <span className="shrink-0 font-mono text-2xs text-subtle-foreground">
          {entry.number}
        </span>
        <span className="min-w-0 truncate font-mono text-xs text-foreground">
          {entry.slug}
        </span>
        <span className="ml-auto flex shrink-0 items-center gap-1">
          {entry.tags.map((tag) => (
            <TagChip key={tag} tag={tag} />
          ))}
        </span>
      </div>
      <p
        className={cn(
          "text-xs text-foreground",
          entry.retired && "text-muted-foreground line-through",
        )}
      >
        {entry.statement}
      </p>
      {outsideVocabulary.length > 0 ? (
        <p className="text-2xs text-destructive">
          {outsideVocabulary.join(" ")} outside this file's tag vocabulary — the
          plans gate refuses it.
        </p>
      ) : null}
      {entry.retired ? (
        <p className="text-2xs text-muted-foreground">
          Retired — the entry keeps its number and stays in the file.
        </p>
      ) : (
        <ul className="flex flex-col gap-0.5">
          {entry.steps.map((step, index) => (
            <li
              key={`${String(index)}-${step.keyword}`}
              className="font-mono text-2xs text-muted-foreground"
            >
              <span className="text-subtle-foreground">{step.keyword}</span>{" "}
              {step.text}
            </li>
          ))}
        </ul>
      )}
      <div className="flex items-center gap-1">
        {entry.retired ? null : (
          <button
            type="button"
            aria-label={`Edit entry ${entry.shortId}`}
            onClick={onEdit}
            className={MUTED_ACTION_CLASS}
          >
            Edit
          </button>
        )}
        {entry.retired ? null : (
          <button
            type="button"
            aria-label={`Retire entry ${entry.shortId}`}
            onClick={onRetire}
            className={MUTED_ACTION_CLASS}
          >
            Retire
          </button>
        )}
      </div>
    </div>
  );
}

function StepRow({
  step,
  index,
  onChange,
  onRemove,
}: {
  step: RequirementStep;
  index: number;
  onChange: (next: RequirementStep) => void;
  onRemove: () => void;
}) {
  return (
    <div className="flex items-center gap-1">
      <select
        aria-label={`Step ${String(index + 1)} keyword`}
        value={step.keyword}
        onChange={(event) => {
          onChange({ ...step, keyword: event.target.value });
        }}
        className={FIELD_CLASS}
      >
        {STEP_KEYWORDS.map((keyword) => (
          <option key={keyword} value={keyword}>
            {keyword}
          </option>
        ))}
      </select>
      <Input
        aria-label={`Step ${String(index + 1)} text`}
        value={step.text}
        onChange={(event) => {
          onChange({ ...step, text: event.target.value });
        }}
        className="h-6 text-xs"
      />
      <button
        type="button"
        aria-label={`Remove step ${String(index + 1)}`}
        onClick={onRemove}
        className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-subtle-foreground hover:bg-state-hover hover:text-foreground"
      >
        <Icon name="X" className="size-3" />
      </button>
    </div>
  );
}

function EntryForm({
  idPrefix,
  displayPrefix,
  slugSuffix,
  initial,
  extra,
  submitLabel,
  deriveSlug,
  onSubmit,
  onCancel,
}: {
  idPrefix: string;
  displayPrefix: string;
  slugSuffix: string;
  initial: FormInitial;
  extra: readonly string[];
  submitLabel: string;
  deriveSlug: boolean;
  onSubmit: (input: EntryInput) => void;
  onCancel: () => void;
}) {
  const [slug, setSlug] = useState(slugSuffix);
  const [slugTouched, setSlugTouched] = useState(!deriveSlug);
  const [statement, setStatement] = useState(initial.statement);
  const [kind, setKind] = useState<Kind | "">(initial.kind);
  const [draft, setDraft] = useState(initial.draft);
  const [unimplemented, setUnimplemented] = useState(initial.unimplemented);
  const [steps, setSteps] = useState<RequirementStep[]>(initial.steps);

  const shownSlug = slugTouched ? slug : slugify(statement);
  const usableSteps = steps.filter((step) => step.text.trim().length > 0);
  const ready =
    statement.trim().length > 0 &&
    shownSlug.length > 0 &&
    kind !== "" &&
    usableSteps.length > 0;

  const submit = () => {
    if (!ready) return;
    onSubmit({
      slug: shownSlug,
      statement: statement.trim(),
      kind,
      draft,
      unimplemented,
      steps: usableSteps,
    });
  };

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center gap-1.5">
        <label
          htmlFor={`${idPrefix}-slug`}
          className="w-16 shrink-0 text-2xs text-muted-foreground"
        >
          Id
        </label>
        <span className="shrink-0 font-mono text-xs text-subtle-foreground">
          {displayPrefix}
        </span>
        <Input
          id={`${idPrefix}-slug`}
          aria-label="Slug"
          value={shownSlug}
          onChange={(event) => {
            setSlugTouched(true);
            setSlug(event.target.value);
          }}
          className="h-6 font-mono text-xs"
          placeholder="short-slug"
        />
      </div>
      <div className="flex items-center gap-1.5">
        <label
          htmlFor={`${idPrefix}-statement`}
          className="w-16 shrink-0 text-2xs text-muted-foreground"
        >
          Statement
        </label>
        <Input
          id={`${idPrefix}-statement`}
          aria-label="Statement"
          value={statement}
          onChange={(event) => {
            setStatement(event.target.value);
          }}
          className="h-6 text-xs"
          placeholder="what must hold, in one sentence"
        />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-1 text-2xs text-muted-foreground">
          Kind
          <select
            aria-label="Kind"
            value={kind}
            onChange={(event) => {
              const next = event.target.value;
              setKind(KINDS.find((candidate) => candidate === next) ?? "");
            }}
            className={FIELD_CLASS}
          >
            <option value="">choose…</option>
            {KINDS.map((candidate) => (
              <option key={candidate} value={candidate}>
                {candidate}
              </option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-1 text-2xs text-muted-foreground">
          <Checkbox
            aria-label="Draft"
            checked={draft}
            onCheckedChange={(checked) => {
              setDraft(checked === true);
            }}
            className="size-3.5"
          />
          @draft
        </label>
        <label className="flex items-center gap-1 text-2xs text-muted-foreground">
          <Checkbox
            aria-label="Unimplemented"
            checked={unimplemented}
            onCheckedChange={(checked) => {
              setUnimplemented(checked === true);
            }}
            className="size-3.5"
          />
          @unimplemented
        </label>
        {extra.length > 0 ? (
          <span className="text-2xs text-subtle-foreground">
            keeps {extra.join(" ")}
          </span>
        ) : null}
      </div>
      <div className="flex flex-col gap-1">
        {steps.map((step, index) => (
          <StepRow
            key={`${String(index)}-${step.keyword}`}
            step={step}
            index={index}
            onChange={(next) => {
              setSteps((current) =>
                current.map((candidate, at) => (at === index ? next : candidate)),
              );
            }}
            onRemove={() => {
              setSteps((current) => current.filter((_, at) => at !== index));
            }}
          />
        ))}
        <button
          type="button"
          onClick={() => {
            setSteps((current) => [...current, { keyword: "And", text: "" }]);
          }}
          className={cn(MUTED_ACTION_CLASS, "self-start")}
        >
          Add step
        </button>
      </div>
      <div className="flex items-center justify-end gap-1">
        <button type="button" onClick={onCancel} className={MUTED_ACTION_CLASS}>
          Cancel
        </button>
        <button
          type="button"
          disabled={!ready}
          onClick={submit}
          className={PRIMARY_ACTION_CLASS}
        >
          {submitLabel}
        </button>
      </div>
    </div>
  );
}

function RetireForm({
  entry,
  onConfirm,
  onCancel,
}: {
  entry: RequirementEntry;
  onConfirm: (reason: string) => void;
  onCancel: () => void;
}) {
  const [reason, setReason] = useState("");
  const ready = reason.trim().length > 0;
  return (
    <div className="flex flex-col gap-1.5">
      <p className="text-2xs text-muted-foreground">
        Retiring keeps {entry.shortId} in the file, struck through: ids are
        append-only, so a retired entry is never deleted or renumbered.
      </p>
      <Input
        aria-label="Retirement reason"
        value={reason}
        onChange={(event) => {
          setReason(event.target.value);
        }}
        className="h-6 text-xs"
        placeholder="why it is retired, and its successor if it has one"
      />
      <div className="flex items-center justify-end gap-1">
        <button type="button" onClick={onCancel} className={MUTED_ACTION_CLASS}>
          Cancel
        </button>
        <button
          type="button"
          disabled={!ready}
          onClick={() => {
            onConfirm(reason.trim());
          }}
          className={PRIMARY_ACTION_CLASS}
        >
          Retire entry
        </button>
      </div>
    </div>
  );
}

const BLANK_ENTRY: FormInitial = {
  slug: "",
  statement: "",
  kind: "functional",
  draft: true,
  unimplemented: false,
  steps: [
    { keyword: "Given", text: "" },
    { keyword: "When", text: "" },
    { keyword: "Then", text: "" },
  ],
};

export function StructuredEditor({
  text,
  planSlug,
  onChange,
}: StructuredEditorProps) {
  const doc = useMemo(
    () => parseRequirementsDocument(text, planSlug),
    [planSlug, text],
  );
  const [panel, setPanel] = useState<Panel | null>(null);

  if (!doc.structured) return null;

  const nextPrefix = `${formatEntryNumber(nextEntryNumber(doc))}-`;

  const addEntry = (input: EntryInput) => {
    onChange(
      appendEntry(doc, {
        slug: input.slug,
        statement: input.statement,
        kind: input.kind,
        draft: input.draft,
        unimplemented: input.unimplemented,
        steps: input.steps,
      }),
    );
    setPanel(null);
  };

  const editEntry = (entry: RequirementEntry, input: EntryInput) => {
    onChange(
      updateEntry(doc, entry.id, {
        shortId: `${entry.number}-${input.slug}`,
        statement: input.statement,
        tags: composeTags(
          input.kind,
          input.draft,
          input.unimplemented,
          extraTags(entry.tags),
        ),
        steps: input.steps,
      }),
    );
    setPanel(null);
  };

  const retire = (entry: RequirementEntry, reason: string) => {
    onChange(retireEntry(doc, entry.id, reason));
    setPanel(null);
  };

  return (
    <div className="flex max-h-72 flex-col gap-1 overflow-auto">
      {doc.parts.map((part, index) => {
        if (part.kind === "text") {
          if (part.text.trim().length === 0) return null;
          return <ProseBlock key={`text-${String(index)}`} text={part.text} />;
        }
        const entry = part.entry;
        const activePanel =
          panel !== null && panel.id === entry.id ? panel.kind : null;
        return (
          <div
            key={entry.id}
            className="rounded-md border border-border-hairline px-2 py-1.5"
          >
            {activePanel === "edit" ? (
              <div className="flex flex-col gap-1">
                <span className="font-mono text-2xs text-subtle-foreground">
                  Editing {entry.shortId}
                </span>
                <EntryForm
                  idPrefix={`edit-${entry.id}`}
                  displayPrefix={`${entry.number}-`}
                  slugSuffix={entry.slug}
                  initial={{
                    slug: entry.slug,
                    statement: entry.statement,
                    kind: entry.kind ?? "",
                    draft: entry.draft,
                    unimplemented: entry.unimplemented,
                    steps: entry.steps,
                  }}
                  extra={extraTags(entry.tags)}
                  submitLabel="Save entry"
                  deriveSlug={false}
                  onSubmit={(input) => {
                    editEntry(entry, input);
                  }}
                  onCancel={() => {
                    setPanel(null);
                  }}
                />
              </div>
            ) : activePanel === "retire" ? (
              <div className="flex flex-col gap-1">
                <span className="font-mono text-2xs text-subtle-foreground">
                  Retiring {entry.shortId}
                </span>
                <RetireForm
                  entry={entry}
                  onConfirm={(reason) => {
                    retire(entry, reason);
                  }}
                  onCancel={() => {
                    setPanel(null);
                  }}
                />
              </div>
            ) : (
              <EntrySummary
                entry={entry}
                outsideVocabulary={unknownTags(doc, entry.tags)}
                onEdit={() => {
                  setPanel({ kind: "edit", id: entry.id });
                }}
                onRetire={() => {
                  setPanel({ kind: "retire", id: entry.id });
                }}
              />
            )}
          </div>
        );
      })}

      {panel?.kind === "add" ? (
        <div className="rounded-md border border-border-hairline px-2 py-1.5">
          <span className="font-mono text-2xs text-subtle-foreground">
            New entry
          </span>
          <EntryForm
            idPrefix="add-entry"
            displayPrefix={nextPrefix}
            slugSuffix=""
            initial={BLANK_ENTRY}
            extra={[]}
            submitLabel="Add entry"
            deriveSlug
            onSubmit={addEntry}
            onCancel={() => {
              setPanel(null);
            }}
          />
        </div>
      ) : (
        <button
          type="button"
          onClick={() => {
            setPanel({ kind: "add", id: "" });
          }}
          className={cn(MUTED_ACTION_CLASS, "self-start")}
        >
          + Add entry
        </button>
      )}

      {doc.entries.length === 0 ? (
        <p className="text-2xs text-muted-foreground">
          This file declares no entries yet — Add entry writes the first one.
        </p>
      ) : null}
    </div>
  );
}
