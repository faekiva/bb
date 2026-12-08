import { useBbNavigate, type PluginNavPanelProps } from "@get-bb/plugin-sdk/app";
import { useCallback, useMemo, useState } from "react";
import { EmptyState } from "@/components/ui/empty-state";
import { Icon } from "@/components/ui/icon";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ChangelogList } from "../ui/changelog-list.js";
import {
  groupByKind,
  inboxItems,
  needsMe,
  shelvedGroups,
  statusLine,
  statusThreads,
  threadNameIndex,
  titleResolver,
  type KindGroup,
  type StatusGroup,
  waitingItems,
} from "../ui/inbox-data.js";
import { ItemRow } from "../ui/item-row.js";
import { PrsList } from "../ui/pr-list.js";
import {
  INBOX_TABS,
  PANEL_PATH,
  parseInboxRoute,
  threadSubPath,
  type InboxTab,
} from "../ui/route.js";
import { PressButton } from "../ui/press-button.js";
import { HeldThreads, ShelfAsks } from "../ui/sweep-list.js";
import { ThreadGroups } from "../ui/thread-groups.js";
import { type AnswerActions, useAnswerActions } from "../ui/use-answers.js";
import { type FilingActions, useFilingActions } from "../ui/use-filing.js";
import { useInboxSnapshot } from "../ui/use-inbox.js";
import { type ThreadActions, useThreadActions } from "../ui/use-press.js";
import { prActionSource, usePrs, type PrActionSource } from "../ui/use-prs.js";
import { ThreadView } from "./thread-view.js";

type InboxFilter = "needs-me" | "everything";

export function InboxPanel({ subPath }: PluginNavPanelProps) {
  const route = parseInboxRoute(subPath);
  if (route.kind === "thread") {
    return <ThreadView threadId={route.threadId} />;
  }
  return <InboxTabs initialTab={route.kind === "tab" ? route.tab : "inbox"} />;
}

function InboxTabs({ initialTab }: { initialTab: InboxTab }) {
  const snapshot = useInboxSnapshot();
  const answers = useAnswerActions(snapshot.pending, snapshot.refetch);
  const filing = useFilingActions(snapshot.destinations, snapshot.refetch);
  const actions = useThreadActions(snapshot.refetch);
  const prs = usePrs();
  const navigate = useBbNavigate();
  const [tab, setTab] = useState<InboxTab>(initialTab);
  const [filter, setFilter] = useState<InboxFilter>("needs-me");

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
  const openPrs = useCallback(() => {
    setTab("prs");
  }, []);

  const threadNames = useMemo(
    () => threadNameIndex(snapshot.threads),
    [snapshot.threads],
  );
  const readable = useMemo(
    () => titleResolver(snapshot.threads),
    [snapshot.threads],
  );
  const open = useMemo(
    () => inboxItems(snapshot.items, snapshot.threads),
    [snapshot.items, snapshot.threads],
  );
  const waiting = useMemo(() => waitingItems(open), [open]);
  const hidden = useMemo(() => waiting.filter((item) => !needsMe(item)), [waiting]);
  const shown = useMemo(
    () => (filter === "needs-me" ? waiting.filter(needsMe) : waiting),
    [filter, waiting],
  );
  const groups = useMemo(
    () => groupByKind(shown, snapshot.threads),
    [shown, snapshot.threads],
  );
  const standing = useMemo(
    () => statusThreads(snapshot.threads, snapshot.items),
    [snapshot.items, snapshot.threads],
  );
  const shelved = useMemo(
    () => shelvedGroups(snapshot.threads, snapshot.items),
    [snapshot.items, snapshot.threads],
  );
  const prActions = useMemo(
    () => prActionSource(prs.pullRequests, prs.press),
    [prs.pullRequests, prs.press],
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
            const found = INBOX_TABS.find((candidate) => candidate === value);
            if (found !== undefined) setTab(found);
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
      <div className="flex flex-wrap items-center gap-1.5 border-b border-border-hairline px-4 py-1.5">
        <FilterButton
          value="needs-me"
          label="Only what needs me"
          active={filter === "needs-me"}
          onPress={setFilter}
        />
        <FilterButton
          value="everything"
          label="Everything"
          active={filter === "everything"}
          onPress={setFilter}
        />
        {filter === "needs-me" && hidden.length > 0 ? (
          <button
            type="button"
            data-show-everything
            onClick={() => {
              setFilter("everything");
            }}
            className="rounded-sm text-2xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
          >
            {String(hidden.length)} more open{" "}
            {hidden.length === 1 ? "item" : "items"} hidden
          </button>
        ) : null}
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
                readable={readable}
                actions={actions}
                onOpenThreadInbox={openThreadInbox}
              />
              {tab === "inbox" ? (
                <>
                  <InboxKinds
                    groups={groups}
                    filter={filter}
                    answers={answers}
                    filing={filing}
                    prs={prActions}
                    actions={actions}
                    onOpenThread={openThread}
                    onOpenThreadInbox={openThreadInbox}
                    onOpenPrs={openPrs}
                  />
                  <HeldThreads
                    held={snapshot.held}
                    threadNames={threadNames}
                    readable={readable}
                    offerThreadIds={offerThreadIds}
                    actions={actions}
                    onOpenThreadInbox={openThreadInbox}
                  />
                  <WhereThreadsStand
                    groups={standing}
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
                  answers={answers}
                  filing={filing}
                  prs={prActions}
                  actions={actions}
                  onOpenThread={openThread}
                  onOpenThreadInbox={openThreadInbox}
                  onOpenPrs={openPrs}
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

interface FilterButtonProps {
  value: InboxFilter;
  label: string;
  active: boolean;
  onPress: (value: InboxFilter) => void;
}

function FilterButton({ value, label, active, onPress }: FilterButtonProps) {
  return (
    <button
      type="button"
      data-inbox-filter={value}
      aria-pressed={active}
      onClick={() => {
        onPress(value);
      }}
      className={
        active
          ? "rounded-md bg-surface-selected px-2 py-0.5 text-2xs font-medium text-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
          : "rounded-md px-2 py-0.5 text-2xs text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
      }
    >
      {label}
    </button>
  );
}

interface GroupProps {
  answers: AnswerActions;
  filing: FilingActions;
  prs: PrActionSource;
  actions: ThreadActions;
  onOpenThread: (threadId: string) => void;
  onOpenThreadInbox: (threadId: string) => void;
  onOpenPrs: () => void;
}

function InboxKinds({
  groups,
  filter,
  answers,
  filing,
  prs,
  actions,
  onOpenThread,
  onOpenThreadInbox,
  onOpenPrs,
}: GroupProps & {
  groups: readonly KindGroup[];
  filter: InboxFilter;
}) {
  if (groups.length === 0) {
    return (
      <EmptyState
        message={
          filter === "needs-me"
            ? "Nothing needs you right now."
            : "Nothing is waiting on you."
        }
      />
    );
  }
  return (
    <>
      {groups.map((group) => (
        <section key={group.kind} aria-label={group.label}>
          <h2 className="mb-2 flex items-baseline gap-2 text-2xs font-semibold tracking-wide text-subtle-foreground uppercase">
            {group.label}
            <span className="font-normal text-muted-foreground">
              {group.count}
            </span>
          </h2>
          <ThreadGroups
            nodes={group.nodes}
            answers={answers}
            filing={filing}
            prs={prs}
            actions={actions}
            onOpenThread={onOpenThread}
            onOpenThreadInbox={onOpenThreadInbox}
            onOpenPrs={onOpenPrs}
          />
        </section>
      ))}
    </>
  );
}

function ShelvedThreads({
  groups,
  answers,
  filing,
  prs,
  actions,
  onOpenThread,
  onOpenThreadInbox,
  onOpenPrs,
}: GroupProps & { groups: ReturnType<typeof shelvedGroups> }) {
  if (groups.length === 0) {
    return <EmptyState message="No thread is shelved." />;
  }
  return (
    <ul className="space-y-4">
      {groups.map((group) => {
        const rows = waitingItems(group.items);
        return (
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
                {rows.length === 0
                  ? "nothing waiting"
                  : `${String(rows.length)} open`}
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
            {rows.length === 0 ? null : (
              <ul className="space-y-1.5">
                {rows.map((item) => (
                  <ItemRow
                    key={item.id}
                    item={item}
                    showKind
                    answers={answers}
                    filing={filing}
                    prs={prs}
                    onOpenThread={onOpenThread}
                    onOpenThreadInbox={onOpenThreadInbox}
                    onOpenPrs={onOpenPrs}
                  />
                ))}
              </ul>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function WhereThreadsStand({
  groups,
  onOpenThreadInbox,
}: {
  groups: readonly StatusGroup[];
  onOpenThreadInbox: (threadId: string) => void;
}) {
  if (groups.length === 0) return null;
  return (
    <section aria-label="Where threads stand">
      <h2 className="mb-2 flex items-baseline gap-2 text-2xs font-semibold tracking-wide text-subtle-foreground uppercase">
        Where threads stand
        <span className="font-normal text-muted-foreground">
          {groups.length}
        </span>
      </h2>
      <ul className="space-y-0.5">
        {groups.map((group) => (
          <li
            key={group.thread.id}
            data-thread-status={group.thread.id}
            className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 rounded-md px-1 py-0.5"
          >
            <button
              type="button"
              onClick={() => {
                onOpenThreadInbox(group.thread.id);
              }}
              className="max-w-56 truncate rounded-sm text-2xs font-medium text-foreground underline-offset-2 hover:underline focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
            >
              {group.thread.title}
            </button>
            <span className="min-w-0 flex-1 truncate text-2xs text-muted-foreground">
              {group.status}
            </span>
            <span className="shrink-0 text-2xs text-subtle-foreground">
              {group.count === 0 ? "nothing waiting" : `${String(group.count)} open`}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
