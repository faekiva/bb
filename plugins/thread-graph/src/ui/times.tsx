import { formatCompactRelativeTime } from "@/components/ui/info-list-row";
import { cn } from "@/lib/utils";
import { isRunning, type GraphThread } from "../graph.js";

const CELL = "flex w-12 shrink-0 justify-end";
const CREATED_CELL = `${CELL} max-md:hidden`;

export function lastActiveLabel(thread: GraphThread, now: number): string {
  return isRunning(thread)
    ? "now"
    : formatCompactRelativeTime({ timestamp: thread.lastActiveAt, now });
}

export function TimeHeadings({ className }: { className?: string }) {
  return (
    <div
      aria-hidden="true"
      className={cn(
        "flex justify-end gap-2 pr-2 text-2xs text-subtle-foreground",
        className,
      )}
    >
      <span className={CREATED_CELL}>Created</span>
      <span className={CELL}>Active</span>
    </div>
  );
}

function TimeCell({
  name,
  detail = name,
  timestamp,
  text,
  className,
}: {
  name: string;
  detail?: string;
  timestamp: number;
  text: string;
  className: string;
}) {
  const date = new Date(timestamp);
  return (
    <time
      dateTime={date.toISOString()}
      title={`${detail} ${date.toLocaleString()}`}
      className={cn("relative z-10 text-2xs tabular-nums", className)}
    >
      <span className="sr-only">{name} </span>
      {text}
    </time>
  );
}

export function ThreadTimes({
  thread,
  now,
  freshest,
}: {
  thread: GraphThread;
  now: number;
  freshest: boolean;
}) {
  return (
    <>
      <span className={CREATED_CELL}>
        <TimeCell
          name="Created"
          timestamp={thread.createdAt}
          text={formatCompactRelativeTime({ timestamp: thread.createdAt, now })}
          className="text-subtle-foreground"
        />
      </span>
      <span className={CELL} data-freshest={freshest ? "true" : undefined}>
        <TimeCell
          name="Last active"
          detail={isRunning(thread) ? "Running since" : "Last active"}
          timestamp={thread.lastActiveAt}
          text={lastActiveLabel(thread, now)}
          className={
            freshest
              ? "font-semibold text-foreground"
              : "text-subtle-foreground"
          }
        />
      </span>
    </>
  );
}
