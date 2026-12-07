import { EmptyState } from "@/components/ui/empty-state";
import { Icon } from "@/components/ui/icon";
import { useCallback, useState } from "react";
import { FORGE_LABELS } from "../filing/types.js";
import { PR_PHASE_LABELS } from "../prs/types.js";
import type { PrAction, PrEntry, PrPhase } from "./types.js";
import { usePrs } from "./use-prs.js";

const PHASE_ORDER = ["blocked", "ready", "waiting"] as const;

const PHASE_ICONS = {
  blocked: "CircleX",
  ready: "CircleCheck",
  waiting: "Clock",
} as const satisfies Record<PrPhase, string>;

export interface PrsListProps {
  threadNames: ReadonlyMap<string, string>;
  onOpenThreadInbox: (threadId: string) => void;
}

export function PrsList({ threadNames, onOpenThreadInbox }: PrsListProps) {
  const prs = usePrs();

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between gap-2">
        <p className="text-2xs text-muted-foreground">
          Pull requests from every open thread&apos;s branch, on Forgejo and
          GitHub.
        </p>
        <button
          type="button"
          data-prs-refresh
          disabled={prs.refreshing}
          onClick={prs.refresh}
          className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-2xs text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-60"
        >
          <Icon
            name="Repeat"
            aria-hidden="true"
            className={prs.refreshing ? "size-3 animate-spin" : "size-3"}
          />
          Refresh
        </button>
      </div>
      {prs.status === "loading" ? (
        <EmptyState message="Reading pull requests…" />
      ) : null}
      {prs.status === "error" ? (
        <p role="alert" className="text-xs text-destructive">
          {prs.error ?? "The pull requests could not be read."}
        </p>
      ) : null}
      {prs.status === "ready" && prs.pullRequests.length === 0 ? (
        <EmptyState message="No open thread has a pull request." />
      ) : null}
      {prs.status === "ready"
        ? PHASE_ORDER.map((phase) => {
            const entries = prs.pullRequests.filter(
              (entry) => entry.phase === phase,
            );
            if (entries.length === 0) return null;
            return (
              <section key={phase} aria-label={PR_PHASE_LABELS[phase]}>
                <h2 className="mb-2 flex items-center gap-1.5 text-2xs font-semibold tracking-wide text-subtle-foreground uppercase">
                  <Icon
                    name={PHASE_ICONS[phase]}
                    aria-hidden="true"
                    className="size-3"
                  />
                  {PR_PHASE_LABELS[phase]}
                  <span className="font-normal text-muted-foreground">
                    {entries.length}
                  </span>
                </h2>
                <ul className="space-y-1.5">
                  {entries.map((entry) => (
                    <PrRow
                      key={entry.itemId}
                      entry={entry}
                      thread={threadNames.get(entry.threadId)}
                      press={prs.press}
                      onOpenThreadInbox={onOpenThreadInbox}
                    />
                  ))}
                </ul>
              </section>
            );
          })
        : null}
      {prs.problems.length === 0 ? null : (
        <section aria-label="Could not check">
          <h2 className="mb-2 text-2xs font-semibold tracking-wide text-subtle-foreground uppercase">
            Could not check
          </h2>
          <ul className="space-y-1">
            {prs.problems.map((problem) => (
              <li
                key={`${problem.threadId}-${problem.problem}`}
                data-pr-problem={problem.threadId}
                className="text-2xs leading-4 text-muted-foreground"
              >
                <span className="text-foreground">
                  {threadNames.get(problem.threadId) ?? problem.threadId}
                </span>
                {": "}
                {problem.problem}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

interface PrRowProps {
  entry: PrEntry;
  thread: string | undefined;
  press: (itemId: string, action: PrAction) => Promise<unknown>;
  onOpenThreadInbox: (threadId: string) => void;
}

function PrRow({ entry, thread, press, onOpenThreadInbox }: PrRowProps) {
  const [busy, setBusy] = useState<PrAction | null>(null);
  const [started, setStarted] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const { pullRequest } = entry;

  const act = useCallback(
    (action: PrAction) => {
      setBusy(action);
      setFailure(null);
      void press(entry.itemId, action).then(
        (result) => {
          setBusy(null);
          const child = (result as { childThreadId?: unknown }).childThreadId;
          setStarted(
            typeof child === "string"
              ? `Started child thread ${child}`
              : "Started a child thread",
          );
        },
        (error: unknown) => {
          setBusy(null);
          setFailure(
            error instanceof Error ? error.message : String(error),
          );
        },
      );
    },
    [entry.itemId, press],
  );

  return (
    <li
      data-pr-item={entry.itemId}
      data-pr-phase={entry.phase}
      className="rounded-md border border-border-hairline bg-surface px-3 py-2"
    >
      <div className="flex items-start gap-2">
        <Icon
          name={PHASE_ICONS[entry.phase]}
          aria-hidden="true"
          className="mt-0.5 size-3.5 shrink-0 text-subtle-foreground"
        />
        <div className="min-w-0 flex-1">
          <p className="text-xs leading-5 text-foreground">
            <span data-pr-number>#{pullRequest.number}</span>{" "}
            <span data-pr-title>{pullRequest.title}</span>
          </p>
          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-2xs text-muted-foreground">
            {thread === undefined ? null : (
              <button
                type="button"
                onClick={() => {
                  onOpenThreadInbox(entry.threadId);
                }}
                className="max-w-48 truncate rounded-sm underline-offset-2 hover:text-foreground hover:underline focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
              >
                {thread}
              </button>
            )}
            <span data-pr-forge>
              {FORGE_LABELS[pullRequest.forge]} {pullRequest.host}/
              {pullRequest.repo}
            </span>
            <span data-pr-branches>
              {pullRequest.branch} → {pullRequest.baseBranch}
            </span>
          </div>
          <ul
            data-pr-reasons
            className="mt-1 list-inside list-disc text-2xs leading-4 text-subtle-foreground"
          >
            {entry.reasons.map((reason) => (
              <li key={reason}>{reason}</li>
            ))}
          </ul>
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            {entry.actions.map((action) => (
              <button
                key={action.action}
                type="button"
                data-pr-action={action.action}
                title={action.hint}
                disabled={!action.enabled || busy !== null}
                onClick={() => {
                  act(action.action);
                }}
                className="inline-flex items-center gap-1 rounded-md border border-border-hairline px-2 py-1 text-xs text-foreground transition-colors hover:bg-state-hover focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-60"
              >
                {busy === action.action ? "Starting…" : action.label}
              </button>
            ))}
          </div>
          {started === null ? null : (
            <p role="status" data-pr-started className="mt-1 text-2xs text-muted-foreground">
              {started}
            </p>
          )}
          {failure === null ? null : (
            <p role="alert" data-pr-failure className="mt-1 text-2xs text-destructive">
              {failure}
            </p>
          )}
        </div>
      </div>
    </li>
  );
}
