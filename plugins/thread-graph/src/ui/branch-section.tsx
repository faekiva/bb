import {
  experimental_ThreadStatusGlyph as ThreadStatusGlyph,
  experimental_ThreadTitleText as ThreadTitleText,
  useBbNavigate,
  type PluginSidebarThreadIndicator,
} from "@get-bb/plugin-sdk/app";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import {
  isRunning,
  matchesText,
  openCount,
  RELATION,
  type GraphBranch,
  type GraphThread,
} from "../graph.js";
import { layoutLanes, type LaneRow } from "../layout.js";
import { Lanes } from "./lanes.js";
import { BranchMenu, ThreadMenu } from "./thread-menu.js";
import { lastActiveLabel, ThreadTimes } from "./times.js";
import { useLiveTitle } from "./use-live-title.js";

const COLLAPSED_ROWS = 12;
const NO_MATCHES: ReadonlySet<string> = new Set();

export const QUIET_BUTTON =
  "rounded-md px-2 py-1 text-2xs text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none";

function indicatorFor(thread: GraphThread): PluginSidebarThreadIndicator {
  if (thread.archived) return "none";
  if (isRunning(thread)) return "runtime";
  return thread.status === "error" ? "unread-error" : "none";
}

function relationsByThread(branch: GraphBranch): Map<string, string> {
  const titles = new Map(
    branch.threads.map((thread) => [thread.id, thread.title]),
  );
  const relations = new Map<string, string>();
  for (const link of branch.links) {
    const relation = `${RELATION[link.kind]} ${titles.get(link.from) ?? link.from}`;
    const existing = relations.get(link.to);
    relations.set(
      link.to,
      existing === undefined ? relation : `${existing}, ${relation}`,
    );
  }
  return relations;
}

function rowsToShow(
  branch: GraphBranch,
  isMatch: (thread: GraphThread) => boolean,
): number {
  return branch.threads.reduce(
    (rows, thread, index) =>
      isMatch(thread) ? Math.max(rows, index + 1) : rows,
    COLLAPSED_ROWS,
  );
}

interface ThreadRowProps {
  thread: GraphThread;
  branch: GraphBranch;
  lanes: LaneRow;
  laneCount: number;
  relation: string | undefined;
  projectName: string | undefined;
  now: number;
  focused: boolean;
  matched: boolean;
  onOpenThread?: (threadId: string) => void;
}

function ThreadRow({
  thread,
  branch,
  lanes,
  laneCount,
  relation,
  projectName,
  now,
  focused,
  matched,
  onOpenThread,
}: ThreadRowProps) {
  const navigate = useBbNavigate();
  const ref = useRef<HTMLLIElement>(null);
  const [renamed, setRenamed] = useState(false);
  const title = useLiveTitle(thread, renamed);

  useEffect(() => {
    if (focused) ref.current?.scrollIntoView({ block: "center" });
  }, [focused]);

  return (
    <ThreadMenu
      thread={thread}
      branch={branch}
      onRename={() => setRenamed(true)}
    >
      <li
        ref={ref}
        data-thread-id={thread.id}
        aria-current={focused ? "true" : undefined}
        className={cn(
          "relative flex h-7 items-center gap-2 rounded-md pr-2 hover:bg-state-hover data-[state=open]:bg-state-hover",
          (focused || matched) && "bg-surface-selected",
        )}
      >
        <Lanes row={lanes} laneCount={laneCount} hollow={thread.archived} />
        <a
          href={navigate.experimental_threadHref(thread.id)}
          onClick={(event) => {
            if (
              event.metaKey ||
              event.ctrlKey ||
              event.shiftKey ||
              event.altKey
            ) {
              return;
            }
            event.preventDefault();
            onOpenThread?.(thread.id);
            navigate.toThread(thread.id);
          }}
          className={cn(
            "flex min-w-0 flex-1 items-center text-xs after:absolute after:inset-0 after:rounded-md focus-visible:outline-none focus-visible:after:ring-1 focus-visible:after:ring-ring",
            thread.archived ? "text-muted-foreground" : "text-foreground",
          )}
        >
          <ThreadTitleText title={title} className="min-w-0 truncate" tooltip />
        </a>
        {thread.archived ? <span className="sr-only">archived</span> : null}
        {relation === undefined ? null : (
          <span className="sr-only">{relation}</span>
        )}
        <ThreadStatusGlyph indicator={indicatorFor(thread)} size="compact" />
        {projectName === undefined ? null : (
          <span className="hidden max-w-32 shrink-0 truncate text-2xs text-subtle-foreground md:block">
            {projectName}
          </span>
        )}
        <ThreadTimes
          thread={thread}
          now={now}
          freshest={
            branch.threads.length > 1 && thread.id === branch.freshest.id
          }
        />
      </li>
    </ThreadMenu>
  );
}

export interface BranchSectionProps {
  branch: GraphBranch;
  projectNames: ReadonlyMap<string, string>;
  now: number;
  text?: string;
  matchedIds?: ReadonlySet<string>;
  focusedId?: string;
  onOpenThread?: (threadId: string) => void;
}

export const BranchSection = memo(function BranchSection({
  branch,
  projectNames,
  now,
  text = "",
  matchedIds = NO_MATCHES,
  focusedId,
  onOpenThread,
}: BranchSectionProps) {
  const [expanded, setExpanded] = useState(false);
  const lanes = useMemo(
    () => layoutLanes(branch.threads, branch.links, branch.id),
    [branch],
  );
  const title = useLiveTitle(branch.threads.at(-1)!, false);
  const relations = useMemo(() => relationsByThread(branch), [branch]);
  const laneCount = lanes.reduce((most, row) => Math.max(most, row.width), 1);
  const total = branch.threads.length;
  const isMatch = (thread: GraphThread) =>
    matchedIds.has(thread.id) || matchesText(thread, text);
  const shown =
    expanded || focusedId !== undefined
      ? total
      : Math.min(total, rowsToShow(branch, isMatch));
  const older = total - shown;
  const freshestHidden = branch.threads.indexOf(branch.freshest) >= shown;

  return (
    <section aria-label={branch.title} data-branch-id={branch.id}>
      {total > 1 ? (
        <BranchMenu branch={branch}>
          <header className="flex items-baseline gap-2 rounded-md px-2 py-1 data-[state=open]:bg-state-hover">
            <h2 className="flex min-w-0 text-xs font-semibold text-foreground">
              <ThreadTitleText
                title={title}
                className="min-w-0 truncate"
                tooltip
              />
            </h2>
            <span className="shrink-0 text-2xs text-muted-foreground tabular-nums">
              {total} threads · {openCount(branch)} open
            </span>
          </header>
        </BranchMenu>
      ) : null}
      <ol>
        {branch.threads.slice(0, shown).map((thread, index) => (
          <ThreadRow
            key={thread.id}
            thread={thread}
            branch={branch}
            lanes={lanes[index]!}
            laneCount={laneCount}
            relation={relations.get(thread.id)}
            projectName={projectNames.get(thread.projectId)}
            now={now}
            focused={thread.id === focusedId}
            matched={isMatch(thread)}
            onOpenThread={onOpenThread}
          />
        ))}
      </ol>
      {older > 0 ? (
        <button
          type="button"
          onClick={() => setExpanded(true)}
          className={QUIET_BUTTON}
        >
          Show {older} older {older === 1 ? "thread" : "threads"}
          {freshestHidden
            ? `, last active ${lastActiveLabel(branch.freshest, now)}`
            : null}
        </button>
      ) : null}
    </section>
  );
});
