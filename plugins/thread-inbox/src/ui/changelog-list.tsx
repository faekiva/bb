import { EmptyState } from "@/components/ui/empty-state";
import { EVENT_LABELS, formatWhen } from "./events.js";
import { PressButton } from "./press-button.js";
import type { ThreadActions } from "./use-press.js";
import type { InboxEvent } from "./types.js";

export interface ChangelogListProps {
  events: readonly InboxEvent[];
  threadNames: ReadonlyMap<string, string>;
  actions?: ThreadActions;
  onOpenThreadInbox: (threadId: string) => void;
}

export function ChangelogList({
  events,
  threadNames,
  actions,
  onOpenThreadInbox,
}: ChangelogListProps) {
  if (events.length === 0) {
    return <EmptyState message="Nothing has happened yet." />;
  }
  return (
    <ol className="space-y-1.5">
      {events.map((event) => (
        <li
          key={event.id}
          data-event-id={event.id}
          data-event-kind={event.kind}
          className="flex flex-wrap items-baseline gap-x-2 gap-y-1 rounded-md border border-border-hairline bg-surface px-3 py-2 text-2xs"
        >
          <span className="text-subtle-foreground">{formatWhen(event.at)}</span>
          <span className="font-medium text-foreground">
            {EVENT_LABELS[event.kind]}
          </span>
          <button
            type="button"
            onClick={() => {
              onOpenThreadInbox(event.threadId);
            }}
            className="max-w-48 truncate rounded-sm text-muted-foreground underline-offset-2 hover:text-foreground hover:underline focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
          >
            {threadNames.get(event.threadId) ?? event.threadId}
          </button>
          <span className="min-w-0 flex-1 truncate text-muted-foreground">
            {event.reason}
          </span>
          {event.kind === "thread-archived" && actions !== undefined ? (
            <PressButton
              threadId={event.threadId}
              action="unarchive"
              label="Unarchive"
              hint="Bring this thread back out of the archive."
              actions={actions}
            />
          ) : null}
        </li>
      ))}
    </ol>
  );
}
