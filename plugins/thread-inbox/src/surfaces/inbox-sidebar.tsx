import { useBbNavigate, type PluginNavPanelProps } from "@get-bb/plugin-sdk/app";
import { useCallback, useMemo } from "react";
import { EmptyState } from "@/components/ui/empty-state";
import { Icon } from "@/components/ui/icon";
import {
  inboxItems,
  threadForest,
  waitingItems,
  type SidebarThread,
} from "../ui/inbox-data.js";
import { PANEL_PATH, parseInboxRoute, threadSubPath } from "../ui/route.js";
import { useInboxSnapshot } from "../ui/use-inbox.js";

export function InboxSidebar({ subPath }: PluginNavPanelProps) {
  const snapshot = useInboxSnapshot();
  const navigate = useBbNavigate();
  const route = parseInboxRoute(subPath);
  const activeThreadId = route.kind === "thread" ? route.threadId : null;

  const openAll = useCallback(() => {
    navigate.toPluginPanel(PANEL_PATH);
  }, [navigate]);
  const openThreadInbox = useCallback(
    (threadId: string) => {
      navigate.toPluginPanel(PANEL_PATH, {
        subPath: threadSubPath(threadId),
      });
    },
    [navigate],
  );

  const inbox = useMemo(
    () => waitingItems(inboxItems(snapshot.items, snapshot.threads)),
    [snapshot.items, snapshot.threads],
  );
  const forest = useMemo(
    () => threadForest(snapshot.threads, inbox),
    [inbox, snapshot.threads],
  );

  return (
    <nav aria-label="Threads" className="flex h-full flex-col gap-0.5">
      <button
        type="button"
        aria-current={activeThreadId === null ? "page" : undefined}
        onClick={openAll}
        style={indent(0)}
        className={rowClass(activeThreadId === null)}
      >
        <Icon name="MailOpen" aria-hidden="true" className="size-3.5 shrink-0" />
        <span className="min-w-0 flex-1 truncate text-xs">Inbox</span>
        <span className="shrink-0 text-2xs text-muted-foreground">
          {inbox.length}
        </span>
      </button>
      {forest.map((node) => (
        <SidebarThreadRow
          key={node.thread.id}
          node={node}
          depth={1}
          activeThreadId={activeThreadId}
          onOpen={openThreadInbox}
        />
      ))}
      {snapshot.status === "ready" && forest.length === 0 ? (
        <div className="px-2 py-1">
          <EmptyState message="No thread has open items." />
        </div>
      ) : null}
    </nav>
  );
}

interface SidebarThreadRowProps {
  node: SidebarThread;
  depth: number;
  activeThreadId: string | null;
  onOpen: (threadId: string) => void;
}

function SidebarThreadRow({
  node,
  depth,
  activeThreadId,
  onOpen,
}: SidebarThreadRowProps) {
  const isActive = activeThreadId === node.thread.id;
  return (
    <div className="flex flex-col gap-0.5">
      <button
        type="button"
        data-sidebar-inbox-thread={node.thread.id}
        aria-current={isActive ? "page" : undefined}
        onClick={() => {
          onOpen(node.thread.id);
        }}
        style={indent(depth)}
        className={rowClass(isActive)}
      >
        <Icon
          name={node.children.length === 0 ? "MessageSquare" : "Fork"}
          aria-hidden="true"
          className="size-3.5 shrink-0"
        />
        <span className="min-w-0 flex-1 truncate text-xs">
          {node.thread.title}
        </span>
        <span className="shrink-0 text-2xs text-muted-foreground">
          {node.count}
        </span>
      </button>
      {node.children.map((child) => (
        <SidebarThreadRow
          key={child.thread.id}
          node={child}
          depth={depth + 1}
          activeThreadId={activeThreadId}
          onOpen={onOpen}
        />
      ))}
    </div>
  );
}

function indent(depth: number): { paddingLeft: string } {
  return { paddingLeft: `${String(depth * 12 + 8)}px` };
}

function rowClass(isActive: boolean): string {
  const base =
    "flex w-full items-center gap-2 rounded-md py-1 pr-2 text-left transition-colors focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none";
  return isActive
    ? `${base} bg-surface-selected text-foreground`
    : `${base} text-muted-foreground hover:bg-state-hover hover:text-foreground`;
}
