import { useCallback, useMemo, useState } from "react";
import {
  definePluginApp,
  experimental_useRpcQuery as useRpcQuery,
  useRealtime,
  useRpc,
  type ExperimentalThreadHeaderRowProps,
  type StandardSchemaV1InferOutput,
} from "@get-bb/plugin-sdk/app";
import { Icon } from "@/components/ui/icon";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { requirementsInlineRpcContract } from "./contract.js";
import { parseRequirementsDocument, planSlugFromPath } from "./document.js";
import {
  ACTION_CLASS,
  CHIP_CLASS,
  StructuredEditor,
} from "./entries-editor.js";

const REALTIME_CHANNEL = "requirements-inline";
const NO_FILES: readonly RequirementsFile[] = [];
const NO_DRAFTS: Record<string, Draft> = {};

type ListResult = StandardSchemaV1InferOutput<
  (typeof requirementsInlineRpcContract)["list"]["output"]
>;
type RequirementsFile = ListResult["files"][number];
type ViewMode = "structured" | "raw";

interface Draft {
  text: string;
  baseSha256: string;
}

interface Drafts {
  threadId: string;
  byPath: Record<string, Draft>;
}

interface Conflict {
  threadId: string;
  path: string;
  currentSha256: string | null;
}

interface View {
  path: string | null;
  mode: ViewMode;
  notice: string | null;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function realtimeThreadId(payload: unknown): string | null {
  if (typeof payload !== "object" || payload === null) return null;
  if (!("threadId" in payload)) return null;
  const { threadId } = payload;
  return typeof threadId === "string" ? threadId : null;
}

function summaryText(files: readonly RequirementsFile[]): string {
  const [only] = files;
  if (files.length === 1 && only !== undefined) return only.path;
  return `${files.length} files`;
}

function touchLabel(touch: RequirementsFile["touch"]): string {
  switch (touch) {
    case "edited":
      return "Edited by the agent";
    case "read":
      return "Read by the agent";
    case "touched":
      return "Touched in this thread";
  }
}

function issueText(
  issues: readonly { line: number; message: string }[],
): string | null {
  const [first] = issues;
  if (first === undefined) return null;
  const more = issues.length > 1 ? ` (+${String(issues.length - 1)} more)` : "";
  return `Line ${String(first.line)}: ${first.message}${more}`;
}

function RequirementsEditor({
  threadId,
  environment,
}: ExperimentalThreadHeaderRowProps) {
  const rpc = useRpc<typeof requirementsInlineRpcContract>();
  const environmentId = environment?.id ?? null;
  const enabled = environmentId !== null;
  const query = useRpcQuery({
    contract: requirementsInlineRpcContract,
    method: "list",
    input: { threadId, environmentId: environmentId ?? "" },
    enabled,
  });
  const { refetch } = query;
  const files = query.data?.files ?? NO_FILES;
  const [isOpen, setIsOpen] = useState(false);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Drafts>({ threadId, byPath: {} });
  const [conflict, setConflict] = useState<Conflict | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [view, setView] = useState<View>({
    path: null,
    mode: "structured",
    notice: null,
  });

  const active = useMemo(
    () => files.find((file) => file.path === selectedPath) ?? files[0] ?? null,
    [files, selectedPath],
  );
  const threadDrafts = drafts.threadId === threadId ? drafts.byPath : NO_DRAFTS;
  const activeDraft = active === null ? undefined : threadDrafts[active.path];
  const activeText = activeDraft?.text ?? active?.content ?? "";
  const planSlug = active === null ? "" : planSlugFromPath(active.path);
  const document = useMemo(
    () => parseRequirementsDocument(activeText, planSlug),
    [activeText, planSlug],
  );
  const canEditStructured = document.issues.length === 0;
  const mode = view.path === active?.path ? view.mode : "structured";
  const notice = view.path === active?.path ? view.notice : null;
  const isRaw = mode === "raw" || !canEditStructured;
  const isDirty =
    active !== null &&
    activeDraft !== undefined &&
    activeDraft.text !== active.content;
  const diskChanged =
    activeDraft !== undefined &&
    active !== null &&
    activeDraft.baseSha256 !== active.sha256;
  const dirtyCount = files.filter((file) => {
    const draft = threadDrafts[file.path];
    return draft !== undefined && draft.text !== file.content;
  }).length;
  const activeConflict =
    conflict !== null &&
    conflict.threadId === threadId &&
    active !== null &&
    conflict.path === active.path
      ? conflict
      : null;

  const dropDraft = useCallback(
    (path: string) => {
      setDrafts((current) => {
        if (current.threadId !== threadId) return { threadId, byPath: {} };
        const byPath = { ...current.byPath };
        delete byPath[path];
        return { threadId, byPath };
      });
    },
    [threadId],
  );

  const editDraft = useCallback(
    (path: string, text: string, baseSha256: string) => {
      setDrafts((current) => {
        const byPath = current.threadId === threadId ? current.byPath : {};
        return {
          threadId,
          byPath: { ...byPath, [path]: { text, baseSha256 } },
        };
      });
    },
    [threadId],
  );

  const save = useCallback(
    async (path: string, text: string, expectedSha256: string | null) => {
      setIsSaving(true);
      setSaveError(null);
      try {
        const result = await rpc.call("save", {
          threadId,
          environmentId: environmentId ?? "",
          path,
          content: text,
          expectedSha256,
        });
        if (result.outcome === "saved") {
          setConflict(null);
          dropDraft(path);
          await refetch();
          return;
        }
        setConflict({
          threadId,
          path,
          currentSha256: result.currentSha256,
        });
      } catch (error) {
        setSaveError(errorMessage(error));
      } finally {
        setIsSaving(false);
      }
    },
    [dropDraft, environmentId, refetch, rpc, threadId],
  );

  useRealtime(REALTIME_CHANNEL, (payload) => {
    if (realtimeThreadId(payload) !== threadId) return;
    void refetch();
  });

  if (!enabled || active === null) return null;

  const statusText =
    saveError !== null
      ? saveError
      : activeConflict !== null
        ? "This file changed on disk since you opened it."
        : isSaving
          ? "Saving…"
          : isDirty
            ? diskChanged
              ? "This file changed on disk since you opened it."
              : "Unsaved changes"
            : touchLabel(active.touch);
  const issue = issueText(document.issues);

  return (
    <div
      data-requirements-inline=""
      className="flex shrink-0 flex-col border-b border-border-hairline"
      onKeyDown={(event) => {
        if (event.key !== "s" || !(event.metaKey || event.ctrlKey)) return;
        event.preventDefault();
        if (!isDirty || isSaving) return;
        void save(
          active.path,
          activeText,
          activeConflict !== null
            ? activeConflict.currentSha256
            : (activeDraft?.baseSha256 ?? active.sha256),
        );
      }}
    >
      <div className="flex h-9 items-center gap-2 px-3">
        <Icon
          name="FileText"
          className="size-3.5 shrink-0 text-subtle-foreground"
        />
        <button
          type="button"
          aria-expanded={isOpen}
          onClick={() => {
            setIsOpen((current) => !current);
          }}
          className="flex min-w-0 flex-1 items-center gap-2 text-left text-xs focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
        >
          <span className="shrink-0 font-medium text-foreground">
            Requirements
          </span>
          <span className="min-w-0 truncate text-muted-foreground">
            {summaryText(files)}
          </span>
          {dirtyCount > 0 ? (
            <span className="shrink-0 text-attention-foreground">
              {dirtyCount === 1 ? "1 unsaved" : `${dirtyCount} unsaved`}
            </span>
          ) : null}
        </button>
        <button
          type="button"
          aria-label={isOpen ? "Collapse requirements" : "Expand requirements"}
          onClick={() => {
            setIsOpen((current) => !current);
          }}
          className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-subtle-foreground transition-colors hover:bg-state-hover hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
        >
          <Icon
            name={isOpen ? "ChevronsUp" : "ChevronsDown"}
            className="size-3.5"
          />
        </button>
      </div>

      {isOpen ? (
        <div className="flex flex-col gap-2 px-3 pb-3">
          {files.length > 1 ? (
            <div className="flex flex-wrap items-center gap-1">
              {files.map((file) => {
                const isActive = file.path === active.path;
                const draft = threadDrafts[file.path];
                const fileIsDirty =
                  draft !== undefined && draft.text !== file.content;
                return (
                  <button
                    key={file.path}
                    type="button"
                    onClick={() => {
                      setSelectedPath(file.path);
                      setSaveError(null);
                    }}
                    className={cn(
                      CHIP_CLASS,
                      isActive
                        ? "border-surface-selected-border bg-surface-selected text-foreground"
                        : "border-border-hairline text-muted-foreground hover:bg-state-hover hover:text-foreground",
                    )}
                  >
                    <span className="min-w-0 truncate">{file.path}</span>
                    {fileIsDirty ? (
                      <span
                        aria-label="Unsaved changes"
                        className="size-1.5 shrink-0 rounded-full bg-attention"
                      />
                    ) : null}
                  </button>
                );
              })}
            </div>
          ) : (
            <p className="truncate text-2xs text-muted-foreground">
              {active.path}
            </p>
          )}

          <div className="flex items-center justify-between gap-2">
            <span className="min-w-0 truncate text-2xs text-muted-foreground">
              {isRaw
                ? "Raw markdown"
                : `${String(document.entries.length)} ${document.entries.length === 1 ? "entry" : "entries"}`}
            </span>
            <button
              type="button"
              aria-pressed={isRaw}
              onClick={() => {
                if (isRaw) {
                  if (!canEditStructured) {
                    setView({
                      path: active.path,
                      mode: "raw",
                      notice: `Structured editing is off until the markdown parses — ${issue ?? "fix the file here"}.`,
                    });
                    return;
                  }
                  setView({ path: active.path, mode: "structured", notice: null });
                  return;
                }
                setView({ path: active.path, mode: "raw", notice: null });
              }}
              className={cn(
                ACTION_CLASS,
                "text-muted-foreground hover:bg-state-hover hover:text-foreground",
              )}
            >
              {isRaw ? "Structured view" : "Edit raw markdown"}
            </button>
          </div>

          {isRaw ? (
            <Textarea
              aria-label={`Edit ${active.path}`}
              value={activeText}
              spellCheck={false}
              onChange={(event) => {
                editDraft(
                  active.path,
                  event.target.value,
                  activeDraft?.baseSha256 ?? active.sha256,
                );
              }}
              className="max-h-72 min-h-40 font-mono text-xs"
            />
          ) : (
            <StructuredEditor
              text={activeText}
              planSlug={planSlug}
              onChange={(text) => {
                editDraft(
                  active.path,
                  text,
                  activeDraft?.baseSha256 ?? active.sha256,
                );
              }}
            />
          )}

          {isRaw && !canEditStructured ? (
            <p className="text-2xs text-attention-foreground" role="status">
              Raw markdown only until the file parses — {issue}
            </p>
          ) : null}

          {notice !== null ? (
            <p className="text-2xs text-attention-foreground" role="status">
              {notice}
            </p>
          ) : null}

          <div className="flex items-center justify-between gap-2">
            <span
              className={cn(
                "min-w-0 truncate text-2xs",
                saveError !== null
                  ? "text-destructive"
                  : activeConflict !== null || diskChanged
                    ? "text-attention-foreground"
                    : "text-muted-foreground",
              )}
              role={saveError !== null ? "alert" : "status"}
            >
              {statusText}
            </span>
            <div className="flex shrink-0 items-center gap-1">
              {activeConflict !== null || diskChanged ? (
                <button
                  type="button"
                  className={cn(
                    ACTION_CLASS,
                    "text-muted-foreground hover:bg-state-hover hover:text-foreground",
                  )}
                  onClick={() => {
                    dropDraft(active.path);
                    setConflict(null);
                    setSaveError(null);
                    void refetch();
                  }}
                >
                  Reload
                </button>
              ) : null}
              <button
                type="button"
                disabled={!isDirty || isSaving}
                className={cn(
                  ACTION_CLASS,
                  "bg-surface-selected text-foreground hover:bg-state-hover",
                )}
                onClick={() => {
                  void save(
                    active.path,
                    activeText,
                    activeConflict !== null
                      ? activeConflict.currentSha256
                      : (activeDraft?.baseSha256 ?? active.sha256),
                  );
                }}
              >
                {activeConflict !== null || diskChanged ? "Overwrite" : "Save"}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

export default definePluginApp((app) => {
  app.slots.experimental_threadHeaderRow({
    id: "requirements",
    component: RequirementsEditor,
  });
});
