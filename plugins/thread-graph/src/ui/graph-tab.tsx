import {
  experimental_useRpcQuery as useRpcQuery,
  experimental_useTabVisible as useTabVisible,
  useBbNavigate,
  useRealtime,
  type ExperimentalThreadTabProps,
} from "@get-bb/plugin-sdk/app";
import { useEffect, useMemo, useRef } from "react";
import { EmptyState } from "@/components/ui/empty-state";
import { buildBranches, findBranch } from "../graph.js";
import { GRAPH_CHANNEL, threadGraphRpcContract } from "../rpc.js";
import { ArchiveConfirmProvider } from "./archive-confirm.js";
import { BranchSection, QUIET_BUTTON } from "./branch-section.js";
import { followGraphTo } from "./follow-graph.js";
import { LoadError } from "./load-error.js";
import { MentionsPending } from "./mentions-pending.js";
import { PANEL_PATH, threadSubPath } from "./route.js";
import { TimeHeadings } from "./times.js";
import { useMinute } from "./use-minute.js";

const NO_PROJECT_NAMES: ReadonlyMap<string, string> = new Map();

export function GraphTab({ threadId }: ExperimentalThreadTabProps) {
  const navigate = useBbNavigate();
  const now = useMinute();
  const input = useMemo(() => ({ threadId }), [threadId]);
  const query = useRpcQuery({
    contract: threadGraphRpcContract,
    method: "branch",
    input,
  });
  const visible = useTabVisible();
  const missedChange = useRef(false);
  const { refetch } = query;
  useRealtime(GRAPH_CHANNEL, () => {
    if (visible) void refetch();
    else missedChange.current = true;
  });
  useEffect(() => {
    if (!visible || !missedChange.current) return;
    missedChange.current = false;
    void refetch();
  }, [refetch, visible]);
  const last = useRpcQuery({
    contract: threadGraphRpcContract,
    method: "lastBranch",
    input,
    enabled: query.data === undefined,
  });
  const snapshot = query.data ?? last.data ?? undefined;
  const branch = useMemo(
    () =>
      snapshot === undefined
        ? null
        : findBranch(buildBranches(snapshot.threads, snapshot.links), threadId),
    [snapshot, threadId],
  );

  return (
    <ArchiveConfirmProvider>
      <div className="flex flex-col gap-3">
        {query.error ? <LoadError error={query.error} /> : null}
        {snapshot?.mentionsPending ? <MentionsPending /> : null}
        {branch !== null ? (
          <>
            <TimeHeadings className="-mb-3" />
            <BranchSection
              key={branch.id}
              branch={branch}
              projectNames={NO_PROJECT_NAMES}
              now={now}
              focusedId={threadId}
              onOpenThread={followGraphTo}
            />
          </>
        ) : query.error ? null : (
          <EmptyState
            message={
              snapshot === undefined
                ? "Loading the thread graph…"
                : "This thread is not in the graph."
            }
          />
        )}
        {branch?.threads.length === 1 ? (
          <p className="px-2 text-xs text-muted-foreground">
            No linked threads yet. Handoffs, child threads, forks and @ mentions
            show up here.
          </p>
        ) : null}
        <button
          type="button"
          onClick={() =>
            navigate.toPluginPanel(PANEL_PATH, {
              subPath: threadSubPath(threadId),
            })
          }
          className={`${QUIET_BUTTON} self-start`}
        >
          Open full graph
        </button>
      </div>
    </ArchiveConfirmProvider>
  );
}
