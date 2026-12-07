import { Icon } from "@/components/ui/icon";
import { PressButton } from "./press-button.js";
import type { ThreadActions } from "./use-press.js";
import type { HeldThread, ShelfResurfacing } from "./types.js";

const SHOWN_IN_THE_INBOX: ReadonlySet<HeldThread["code"]> = new Set([
  "running",
  "failed-turn",
  "open-items",
  "open-pull-request",
]);

export function heldForCleanup(
  held: readonly HeldThread[],
): HeldThread[] {
  return held.filter((entry) => !SHOWN_IN_THE_INBOX.has(entry.code));
}

export interface HeldThreadsProps {
  held: readonly HeldThread[];
  threadNames: ReadonlyMap<string, string>;
  offerThreadIds: ReadonlySet<string>;
  actions: ThreadActions;
  onOpenThreadInbox: (threadId: string) => void;
}

export function HeldThreads({
  held,
  threadNames,
  offerThreadIds,
  actions,
  onOpenThreadInbox,
}: HeldThreadsProps) {
  const shown = heldForCleanup(held);
  if (shown.length === 0) return null;
  return (
    <section aria-label="Held back">
      <h2 className="mb-2 flex items-baseline gap-2 text-2xs font-semibold tracking-wide text-subtle-foreground uppercase">
        Not archived
        <span className="font-normal text-muted-foreground">{shown.length}</span>
      </h2>
      <ul className="space-y-1.5">
        {shown.map((entry) => (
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
                {threadNames.get(entry.threadId) ?? entry.title}
              </button>
              <span className="text-2xs text-subtle-foreground">
                {entry.detail}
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
  actions: ThreadActions;
  onOpenThreadInbox: (threadId: string) => void;
}

export function ShelfAsks({
  resurfacing,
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
                  {entry.title}: {entry.ask.text}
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
                aria-label={`Open thread ${entry.title}`}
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
