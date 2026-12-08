import { useBbNavigate } from "@get-bb/plugin-sdk/app";
import { useCallback, useMemo } from "react";
import { EmptyState } from "@/components/ui/empty-state";
import { Icon } from "@/components/ui/icon";
import { itemsByChild } from "../ui/inbox-data.js";
import { PANEL_PATH } from "../ui/route.js";
import { ThreadGroups } from "../ui/thread-groups.js";
import { useAnswerActions } from "../ui/use-answers.js";
import { useFilingActions } from "../ui/use-filing.js";
import { useInboxSnapshot } from "../ui/use-inbox.js";
import { useThreadActions } from "../ui/use-press.js";
import { prActionSource, usePrs } from "../ui/use-prs.js";

export function ThreadView({ threadId }: { threadId: string }) {
  const snapshot = useInboxSnapshot();
  const answers = useAnswerActions(snapshot.pending, snapshot.refetch);
  const filing = useFilingActions(snapshot.destinations, snapshot.refetch);
  const actions = useThreadActions(snapshot.refetch);
  const prs = usePrs();
  const navigate = useBbNavigate();

  const openThread = useCallback(
    (id: string) => {
      navigate.toThread(id);
    },
    [navigate],
  );
  const openThreadInbox = useCallback(
    (id: string) => {
      navigate.toPluginPanel(PANEL_PATH, { subPath: `thread/${id}` });
    },
    [navigate],
  );
  const openPrs = useCallback(() => {
    navigate.toPluginPanel(PANEL_PATH, { subPath: "prs" });
  }, [navigate]);
  const openAllThreads = useCallback(() => {
    navigate.toPluginPanel(PANEL_PATH);
  }, [navigate]);

  const node = useMemo(
    () => itemsByChild(threadId, snapshot.threads, snapshot.items),
    [snapshot.items, snapshot.threads, threadId],
  );
  const prActions = useMemo(
    () => prActionSource(prs.pullRequests, prs.press),
    [prs.pullRequests, prs.press],
  );
  const title = node?.thread.title ?? threadId;
  const status = node?.status ?? null;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex flex-col gap-1 border-b border-border-hairline px-4 py-2">
        <button
          type="button"
          onClick={openAllThreads}
          className="inline-flex w-fit items-center gap-1 rounded-sm text-2xs text-muted-foreground hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
        >
          <Icon name="ChevronLeft" aria-hidden="true" className="size-3" />
          All threads
        </button>
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
          <h1 className="max-w-96 truncate text-sm font-medium text-foreground">
            {title}
          </h1>
          <button
            type="button"
            onClick={() => {
              openThread(threadId);
            }}
            className="rounded-sm text-2xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
          >
            Open thread
          </button>
        </div>
        {status === null ? null : (
          <p
            data-thread-status-line
            className="min-w-0 truncate text-2xs text-muted-foreground"
          >
            {status}
          </p>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-4 md:p-5">
        <div className="mx-auto w-full max-w-3xl">
          {snapshot.status === "loading" ? (
            <EmptyState message="Loading this thread's items…" />
          ) : null}
          {snapshot.status === "error" ? (
            <p role="alert" className="text-xs text-destructive">
              {snapshot.error ?? "This thread's inbox could not be loaded."}
            </p>
          ) : null}
          {snapshot.status === "ready" && node === null ? (
            <EmptyState message="This thread is not in the inbox." />
          ) : null}
          {snapshot.status === "ready" && node !== null ? (
            <ThreadGroups
              nodes={[node]}
              answers={answers}
              filing={filing}
              prs={prActions}
              actions={actions}
              onOpenThread={openThread}
              onOpenThreadInbox={openThreadInbox}
              onOpenPrs={openPrs}
            />
          ) : null}
        </div>
      </div>
    </div>
  );
}
