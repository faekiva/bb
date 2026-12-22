import {
  experimental_useThreadActions as useThreadActions,
  experimental_useThreadRequests as useThreadRequests,
  useBbNavigate,
  useSdk,
} from "@get-bb/plugin-sdk/app";
import { useEffect, useMemo, useState, type ReactElement } from "react";
import {
  ActionMenuItem,
  ActionMenuSeparator,
  type ActionMenuSurface,
} from "@/components/ui/action-menu-items";
import { useIsCompactViewport } from "@/components/ui/hooks/use-compact-viewport";
import type { IconName } from "@/components/ui/icon";
import { planArchiveBranch, planArchiveEarlier } from "../archive-plan.js";
import { plural, type GraphBranch, type GraphThread } from "../graph.js";
import { useArchiveConfirm } from "./archive-confirm.js";
import { continueInNewThread } from "./continue-thread.js";
import { ResponsiveContextMenu } from "./responsive-context-menu.js";
import { restoreThread } from "./restore.js";

const SPLIT = "bb--core/split";
const COPY_LINK = "bb--core/copyLink";
const RENAME = "bb--core/rename";
const CORE_KEYS = { keys: [SPLIT, COPY_LINK, RENAME] };

function afterMenuCloses(run: () => void): void {
  window.setTimeout(run, 0);
}

function useLostEnvironment(thread: GraphThread): boolean {
  const sdk = useSdk();
  const [lost, setLost] = useState(false);
  useEffect(() => {
    if (thread.archived) return;
    const controller = new AbortController();
    sdk.threads.get({ threadId: thread.id, signal: controller.signal }).then(
      ({ canRestoreEnvironment }) => {
        if (!controller.signal.aborted) setLost(canRestoreEnvironment);
      },
      () => {},
    );
    return () => controller.abort();
  }, [sdk, thread.archived, thread.id]);
  return lost;
}

interface ThreadMenuItemsProps {
  thread: GraphThread;
  branch: GraphBranch;
  surface: ActionMenuSurface;
  onRename: () => void;
}

function ThreadMenuItems({
  thread,
  branch,
  surface,
  onRename,
}: ThreadMenuItemsProps) {
  const sdk = useSdk();
  const navigate = useBbNavigate();
  const requests = useThreadRequests();
  const confirmArchive = useArchiveConfirm();
  const isCompact = useIsCompactViewport();
  const lostEnvironment = useLostEnvironment(thread);
  const entries = useThreadActions(thread, CORE_KEYS);
  const earlier = useMemo(
    () => planArchiveEarlier(branch, thread.id),
    [branch, thread.id],
  );

  function coreItem(
    key: string,
    icon: IconName,
    label: string,
    onRun?: () => void,
  ) {
    const action = entries.find((entry) => entry.key === key)?.action;
    return (
      <ActionMenuItem
        surface={surface}
        icon={action?.icon ?? icon}
        disabled={action === undefined || action.disabled}
        onSelect={() => {
          onRun?.();
          void action?.run();
        }}
      >
        {action?.label ?? label}
      </ActionMenuItem>
    );
  }

  const canSplit =
    entries.length === 0
      ? !isCompact
      : entries.some((entry) => entry.key === SPLIT);
  return (
    <>
      {canSplit ? coreItem(SPLIT, "Columns2", "Open in split") : null}
      <ActionMenuItem
        surface={surface}
        icon="MessageSquarePlus"
        onSelect={() => void continueInNewThread(sdk, navigate, thread)}
      >
        Continue in new thread
      </ActionMenuItem>
      {coreItem(COPY_LINK, "Copy", "Copy link")}
      <ActionMenuSeparator surface={surface} />
      {coreItem(RENAME, "Edit", "Rename", onRename)}
      <ActionMenuSeparator surface={surface} />
      {thread.archived ? (
        <ActionMenuItem
          surface={surface}
          icon="ArchiveRestore"
          onSelect={() => void restoreThread(sdk, thread)}
        >
          Restore
        </ActionMenuItem>
      ) : (
        <ActionMenuItem
          surface={surface}
          icon="Archive"
          onSelect={() =>
            afterMenuCloses(() => void requests.requestArchive([thread.id]))
          }
        >
          Archive
        </ActionMenuItem>
      )}
      {earlier.chosen.length > 0 ? (
        <ActionMenuItem
          surface={surface}
          icon="Archive"
          onSelect={() =>
            afterMenuCloses(() =>
              confirmArchive({
                title: `Archive ${plural(earlier.chosen.length, "earlier thread")}?`,
                plan: earlier,
              }),
            )
          }
        >
          Archive {plural(earlier.chosen.length, "earlier thread")}
        </ActionMenuItem>
      ) : null}
      {!thread.archived && lostEnvironment ? (
        <ActionMenuItem
          surface={surface}
          icon="ArchiveRestore"
          onSelect={() => void restoreThread(sdk, thread)}
        >
          Restore environment
        </ActionMenuItem>
      ) : null}
    </>
  );
}

export function ThreadMenu({
  thread,
  branch,
  onRename,
  children,
}: Omit<ThreadMenuItemsProps, "surface"> & { children: ReactElement }) {
  return (
    <ResponsiveContextMenu
      label="Thread actions"
      items={(surface) => (
        <ThreadMenuItems
          thread={thread}
          branch={branch}
          surface={surface}
          onRename={onRename}
        />
      )}
    >
      {children}
    </ResponsiveContextMenu>
  );
}

export function BranchMenu({
  branch,
  children,
}: {
  branch: GraphBranch;
  children: ReactElement;
}) {
  const confirmArchive = useArchiveConfirm();
  const plan = planArchiveBranch(branch);
  const count = plural(plan.chosen.length, "open thread");
  return (
    <ResponsiveContextMenu
      label="Branch actions"
      disabled={plan.chosen.length === 0}
      items={(surface) => (
        <ActionMenuItem
          surface={surface}
          icon="Archive"
          onSelect={() =>
            afterMenuCloses(() =>
              confirmArchive({
                title: `Archive this branch's ${count}?`,
                plan,
              }),
            )
          }
        >
          Archive branch ({count})
        </ActionMenuItem>
      )}
    >
      {children}
    </ResponsiveContextMenu>
  );
}
