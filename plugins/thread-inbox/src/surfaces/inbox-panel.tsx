import { useBbNavigate, type PluginNavPanelProps } from "@get-bb/plugin-sdk/app";
import { useCallback, useMemo, useState } from "react";
import { EmptyState } from "@/components/ui/empty-state";
import { Icon } from "@/components/ui/icon";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ChangelogList } from "../ui/changelog-list.js";
import {
  groupByKind,
  inboxItems,
  shelvedGroups,
  statusLine,
  threadNameIndex,
} from "../ui/inbox-data.js";
import { ItemRow } from "../ui/item-row.js";
import { PrsList } from "../ui/pr-list.js";
import { PANEL_PATH, parseInboxRoute, threadSubPath } from "../ui/route.js";
import { PressButton } from "../ui/press-button.js";
import { HeldThreads, ShelfAsks } from "../ui/sweep-list.js";
import { type AnswerActions, useAnswerActions } from "../ui/use-answers.js";
import { type FilingActions, useFilingActions } from "../ui/use-filing.js";
import { useInboxSnapshot } from "../ui/use-inbox.js";
import { type ThreadActions, useThreadActions } from "../ui/use-press.js";
import { ThreadView } from "./thread-view.js";

type InboxTab = "inbox" | "shelved" | "changelog" | "prs";

export function InboxPanel({ subPath }: PluginNavPanelProps) {
  const route = parseInboxRoute(subPath);
  if (route.kind === "thread") {
    return <ThreadView threadId={route.threadId} />;
  }
  return <InboxTabs />;
}

function InboxTabs() {
  const snapshot = useInboxSnapshot();
  const answers = useAnswerActions(snapshot.pending, snapshot.refetch);
  const filing = useFilingActions(snapshot.destinations, snapshot.refetch);
  const actions = useThreadActions(snapshot.refetch);
  const navigate = useBbNavigate();
  const [tab, setTab] = useState<InboxTab>("inbox");

  const openThread = useCallback(
    (threadId: string) => {
      navigate.toThread(threadId);
    },
    [navigate],
  );
  const openThreadInbox = useCallback(
    (threadId: string) => {
      navigate.toPluginPanel(PANEL_PATH, {
        subPath: threadSubPath(threadId),
      });
    },
    [navigate],
  );

  const threadNames = useMemo(
    () => threadNameIndex(snapshot.threads),
    [snapshot.threads],
  );
  const groups = useMemo(
    () => groupByKind(inboxItems(snapshot.items, snapshot.threads)),
    [snapshot.items, snapshot.threads],
  );
  const shelved = useMemo(
    () => shelvedGroups(snapshot.threads, snapshot.items),
    [snapshot.items, snapshot.threads],
  );
  const offerThreadIds = useMemo(
    () =>
      new Set(
        snapshot.items
          .filter((item) => item.kind === "offer")
          .map((item) => item.threadId),
      ),
    [snapshot.items],
  );

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center justify-between gap-2 border-b border-border-hairline px-4 py-2">
        <Tabs
          value={tab}
          onValueChange={(value) => {
            setTab(
              value === "shelved" ||
                value === "changelog" ||
                value === "prs"
                ? value
                : "inbox",
            );
          }}
        >
          <TabsList>
            <TabsTrigger value="inbox">Inbox</TabsTrigger>
            <TabsTrigger value="prs">PRs</TabsTrigger>
            <TabsTrigger value="shelved">Shelved</TabsTrigger>
            <TabsTrigger value="changelog">Changelog</TabsTrigger>
          </TabsList>
        </Tabs>
        <button
          type="button"
          onClick={() => {
            snapshot.refetch();
          }}
          className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-2xs text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
        >
          <Icon name="Repeat" aria-hidden="true" className="size-3" />
          Refresh
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-4 md:p-5">
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-4">
          {snapshot.status === "loading" ? (
            <EmptyState message="Loading the inbox…" />
          ) : null}
          {snapshot.status === "error" ? (
            <p role="alert" className="text-xs text-destructive">
              {snapshot.error ?? "The inbox could not be loaded."}
            </p>
          ) : null}
          {actions.error === null ? null : (
            <p role="alert" className="text-xs text-destructive">
              {actions.error}
            </p>
          )}
          {snapshot.status === "ready" ? (
            <>
              <ShelfAsks
                resurfacing={snapshot.resurfacing}
                actions={actions}
                onOpenThreadInbox={openThreadInbox}
              />
              {tab === "inbox" ? (
                <>
                  <HeldThreads
                    held={snapshot.held}
                    threadNames={threadNames}
                    offerThreadIds={offerThreadIds}
                    actions={actions}
                    onOpenThreadInbox={openThreadInbox}
                  />
                  <InboxKinds
                    groups={groups}
                    threadNames={threadNames}
                    answers={answers}
                    filing={filing}
                    actions={actions}
                    onOpenThread={openThread}
                    onOpenThreadInbox={openThreadInbox}
                  />
                </>
              ) : null}
              {tab === "prs" ? (
                <PrsList
                  threadNames={threadNames}
                  onOpenThreadInbox={openThreadInbox}
                />
              ) : null}
              {tab === "shelved" ? (
                <ShelvedThreads
                  groups={shelved}
                  threadNames={threadNames}
                  answers={answers}
                  filing={filing}
                  actions={actions}
                  onOpenThread={openThread}
                  onOpenThreadInbox={openThreadInbox}
                />
              ) : null}
              {tab === "changelog" ? (
                <ChangelogList
                  events={snapshot.events}
                  threadNames={threadNames}
                  actions={actions}
                  onOpenThreadInbox={openThreadInbox}
                />
              ) : null}
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}

interface GroupProps {
  threadNames: ReadonlyMap<string, string>;
  answers: AnswerActions;
  filing: FilingActions;
  actions: ThreadActions;
  onOpenThread: (threadId: string) => void;
  onOpenThreadInbox: (threadId: string) => void;
}

function InboxKinds({
  groups,
  threadNames,
  answers,
  filing,
  actions,
  onOpenThread,
  onOpenThreadInbox,
}: GroupProps & { groups: ReturnType<typeof groupByKind> }) {
  if (groups.length === 0) {
    return <EmptyState message="Nothing is waiting on you." />;
  }
  return (
    <>
      {groups.map((group) => (
        <section key={group.kind} aria-label={group.label}>
          <h2 className="mb-2 flex items-baseline gap-2 text-2xs font-semibold tracking-wide text-subtle-foreground uppercase">
            {group.label}
            {group.kind === "status" ? null : (
              <span className="font-normal text-muted-foreground">
                {group.items.length}
              </span>
            )}
          </h2>
          <ul className="space-y-1.5">
            {group.items.map((item) => (
              <ItemRow
                key={item.id}
                item={item}
                thread={threadNames.get(item.threadId) ?? item.threadId}
                answers={answers}
                filing={filing}
                onOpenThread={onOpenThread}
                onOpenThreadInbox={onOpenThreadInbox}
              />
            ))}
          </ul>
        </section>
      ))}
    </>
  );
}

function ShelvedThreads({
  groups,
  threadNames,
  answers,
  filing,
  actions,
  onOpenThread,
  onOpenThreadInbox,
}: GroupProps & { groups: ReturnType<typeof shelvedGroups> }) {
  if (groups.length === 0) {
    return <EmptyState message="No thread is shelved." />;
  }
  return (
    <ul className="space-y-4">
      {groups.map((group) => (
        <li key={group.thread.id} data-shelved-thread={group.thread.id}>
          <div className="mb-2 flex flex-wrap items-baseline gap-x-2 gap-y-1">
            <button
              type="button"
              onClick={() => {
                onOpenThreadInbox(group.thread.id);
              }}
              className="max-w-72 truncate rounded-sm text-xs font-medium text-foreground hover:underline focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
            >
              {group.thread.title}
            </button>
            <span className="text-2xs text-muted-foreground">
              {group.items.length === 0
                ? "nothing waiting"
                : `${String(group.items.length)} open`}
            </span>
            {statusLine(group.items) === null ? null : (
              <span className="min-w-0 truncate text-2xs text-muted-foreground">
                {statusLine(group.items)}
              </span>
            )}
            <PressButton
              threadId={group.thread.id}
              action="unshelve"
              label="Unshelve"
              hint="Put it back in the Inbox now."
              actions={actions}
            />
            <PressButton
              threadId={group.thread.id}
              action="archive"
              label="Archive"
              hint="Archive this thread and every thread under it, closing what it was waiting on."
              actions={actions}
            />
          </div>
          {group.items.length === 0 ? null : (
            <ul className="space-y-1.5">
              {group.items.map((item) => (
                <ItemRow
                  key={item.id}
                  item={item}
                  showKind
                  answers={answers}
                  filing={filing}
                  onOpenThread={onOpenThread}
                  onOpenThreadInbox={onOpenThreadInbox}
                />
              ))}
            </ul>
          )}
        </li>
      ))}
    </ul>
  );
}
