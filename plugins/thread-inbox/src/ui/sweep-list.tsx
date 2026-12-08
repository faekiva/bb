import { Icon } from "@/components/ui/icon";
import { useState } from "react";
import { PressButton } from "./press-button.js";
import type { ThreadActions } from "./use-press.js";
import type { HeldThread, ShelfResurfacing } from "./types.js";

const SHOWN_IN_THE_INBOX: ReadonlySet<HeldThread["code"]> = new Set([
  "running",
  "failed-turn",
  "open-items",
  "open-pull-request",
]);

const HELD_LABELS: Record<HeldThread["code"], string> = {
  running: "still running",
  "pending-interaction": "waiting on you",
  "failed-turn": "last turn failed",
  "empty-last-reply": "no reply to read",
  "not-extracted": "reply not read yet",
  "open-items": "open items",
  "open-pull-request": "open pull request",
  "open-descendants": "child still open",
  "uncommitted-work": "uncommitted work",
  "unpushed-commits": "unpushed commits",
  "workspace-unreadable": "checkout unreadable",
};

const HELD_ORDER: Record<HeldThread["code"], number> = {
  "uncommitted-work": 0,
  "unpushed-commits": 1,
  "workspace-unreadable": 2,
  "open-descendants": 3,
  "pending-interaction": 4,
  "not-extracted": 5,
  "empty-last-reply": 6,
  "open-items": 7,
  "open-pull-request": 8,
  running: 9,
  "failed-turn": 10,
};

const HELD_BEFORE_COLLAPSE = 4;

export function heldForCleanup(
  held: readonly HeldThread[],
): HeldThread[] {
  return held.filter((entry) => !SHOWN_IN_THE_INBOX.has(entry.code));
}

export function heldLabel(code: HeldThread["code"]): string {
  return HELD_LABELS[code];
}

export function heldInReadingOrder(held: readonly HeldThread[]): HeldThread[] {
  return [...held].sort((left, right) => {
    const byCondition = HELD_ORDER[left.code] - HELD_ORDER[right.code];
    if (byCondition !== 0) return byCondition;
    return left.title.localeCompare(right.title);
  });
}

export interface HeldThreadsProps {
  held: readonly HeldThread[];
  threadNames: ReadonlyMap<string, string>;
  readable: (title: string) => string;
  offerThreadIds: ReadonlySet<string>;
  actions: ThreadActions;
  onOpenThreadInbox: (threadId: string) => void;
}

export function HeldThreads({
  held,
  threadNames,
  readable,
  offerThreadIds,
  actions,
  onOpenThreadInbox,
}: HeldThreadsProps) {
  const [expanded, setExpanded] = useState(false);
  const shown = heldInReadingOrder(heldForCleanup(held));
  if (shown.length === 0) return null;
  const collapsible = shown.length > HELD_BEFORE_COLLAPSE;
  const listed = collapsible && !expanded ? [] : shown;
  return (
    <section aria-label="Held back">
      <h2 className="mb-2 flex items-baseline gap-2 text-2xs font-semibold tracking-wide text-subtle-foreground uppercase">
        Not archived
        <span className="font-normal text-muted-foreground">{shown.length}</span>
        {collapsible ? (
          <button
            type="button"
            data-held-toggle
            aria-expanded={expanded}
            onClick={() => {
              setExpanded(!expanded);
            }}
            className="ml-auto rounded-sm text-2xs font-normal text-muted-foreground normal-case underline-offset-2 hover:text-foreground hover:underline focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
          >
            {expanded ? "Hide" : `Show ${String(shown.length)}`}
          </button>
        ) : null}
      </h2>
      <ul className="space-y-1.5">
        {listed.map((entry) => (
          <li
            key={entry.threadId}
            data-held-thread={entry.threadId}
            data-held-code={entry.code}
            className="rounded-md border border-border-hairline bg-surface px-3 py-2"
          >
            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
              <button
                type="button"
                onClick={() => {
                  onOpenThreadInbox(entry.threadId);
                }}
                className="max-w-72 truncate rounded-sm text-xs font-medium text-foreground hover:underline focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
              >
                {threadNames.get(entry.threadId) ?? readable(entry.title)}
              </button>
              <span
                data-held-label={entry.code}
                className="text-2xs text-subtle-foreground"
              >
                {heldLabel(entry.code)}
              </span>
            </div>
            <p className="mt-1 text-xs leading-5 text-foreground">
              {entry.reason}
            </p>
            <div className="mt-1 flex flex-wrap items-center gap-1.5">
              {offerThreadIds.has(entry.threadId) ? (
                <PressButton
                  threadId={entry.threadId}
                  action="nudge"
                  label="Nudge"
                  hint="Send the thread one message asking it to pick the offer back up."
                  actions={actions}
                />
              ) : null}
              <PressButton
                threadId={entry.threadId}
                action="archive"
                label="Archive"
                hint="Archive this thread and every thread under it, closing what it was waiting on."
                actions={actions}
              />
              <PressButton
                threadId={entry.threadId}
                action="shelve"
                label="Shelve"
                hint="Park it out of the Inbox until a Tuesday asks whether you still want it."
                actions={actions}
              />
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

export interface ShelfAsksProps {
  resurfacing: readonly ShelfResurfacing[];
  readable: (title: string) => string;
  actions: ThreadActions;
  onOpenThreadInbox: (threadId: string) => void;
}

export function ShelfAsks({
  resurfacing,
  readable,
  actions,
  onOpenThreadInbox,
}: ShelfAsksProps) {
  if (resurfacing.length === 0) return null;
  return (
    <section aria-label="Shelved threads asking">
      <h2 className="mb-2 flex items-baseline gap-2 text-2xs font-semibold tracking-wide text-subtle-foreground uppercase">
        Shelved
        <span className="font-normal text-muted-foreground">
          {resurfacing.length}
        </span>
      </h2>
      <ul className="space-y-1.5">
        {resurfacing.map((entry) => (
          <li
            key={entry.threadId}
            data-shelf-ask={entry.threadId}
            className="rounded-md border border-border-hairline bg-surface px-3 py-2"
          >
            <div className="flex items-start gap-2">
              <Icon
                name="MessageQuestion"
                aria-hidden="true"
                className="mt-0.5 size-3.5 shrink-0 text-subtle-foreground"
              />
              <div className="min-w-0 flex-1">
                <p className="text-xs leading-5 text-foreground">
                  {readable(entry.title)}: {entry.ask.text}
                </p>
                <div className="mt-1 flex flex-wrap items-center gap-1.5">
                  {entry.ask.actions.map((action) => (
                    <PressButton
                      key={action.action}
                      threadId={entry.threadId}
                      action={action.action}
                      label={action.label}
                      hint={action.hint}
                      actions={actions}
                    />
                  ))}
                </div>
              </div>
              <button
                type="button"
                aria-label={`Open thread ${readable(entry.title)}`}
                onClick={() => {
                  onOpenThreadInbox(entry.threadId);
                }}
                className="mt-0.5 inline-flex size-5 shrink-0 items-center justify-center rounded-sm text-subtle-foreground transition-colors hover:bg-state-hover hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
              >
                <Icon name="ArrowUpRight" aria-hidden="true" className="size-3" />
              </button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
