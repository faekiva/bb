import {
  experimental_useRpcQuery as useRpcQuery,
  useBbNavigate,
  useRealtime,
  type PluginNavPanelProps,
} from "@get-bb/plugin-sdk/app";
import {
  useDeferredValue,
  useId,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { EmptyState } from "@/components/ui/empty-state";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import {
  buildBranches,
  filterBranches,
  findBranch,
  relatedBranches,
  type BranchFilter,
  type GraphBranch,
} from "../graph.js";
import {
  GRAPH_CHANNEL,
  threadGraphRpcContract,
  type GraphSnapshot,
} from "../rpc.js";
import { ArchiveConfirmProvider } from "./archive-confirm.js";
import { BranchSection, QUIET_BUTTON } from "./branch-section.js";
import { LinkLegend } from "./lanes.js";
import { LoadError } from "./load-error.js";
import { MentionsPending } from "./mentions-pending.js";
import { focusedThreadId, PANEL_PATH } from "./route.js";
import { TimeHeadings } from "./times.js";
import { useBranchFilter } from "./use-branch-filter.js";
import { useMinute } from "./use-minute.js";
import {
  useRelatedThreads,
  type RelatedSearch,
} from "./use-related-threads.js";

const BRANCH_PAGE_SIZE = 100;
const RELATED_PAGE_SIZE = 10;
const RELATED_NOTE: Record<RelatedSearch["status"], string | null> = {
  idle: null,
  loading: "Finding related branches…",
  failed: "Couldn’t find related branches",
};
const ALL_PROJECTS = "all";
const NO_INPUT = {};

export function GraphPanel({ subPath }: PluginNavPanelProps) {
  const query = useRpcQuery({
    contract: threadGraphRpcContract,
    method: "graph",
    input: NO_INPUT,
  });
  useRealtime(GRAPH_CHANNEL, () => {
    void query.refetch();
  });
  const last = useRpcQuery({
    contract: threadGraphRpcContract,
    method: "lastGraph",
    input: NO_INPUT,
    enabled: query.data === undefined,
  });
  const snapshot = query.data ?? last.data ?? undefined;
  const branches = useMemo(
    () =>
      snapshot === undefined
        ? []
        : buildBranches(snapshot.threads, snapshot.links),
    [snapshot],
  );
  const projectNames = useMemo(
    () =>
      new Map(snapshot?.projects.map((project) => [project.id, project.name])),
    [snapshot],
  );

  if (snapshot === undefined) {
    return (
      <PanelBody>
        {query.error ? (
          <LoadError error={query.error} />
        ) : (
          <EmptyState message="Loading the thread graph…" />
        )}
      </PanelBody>
    );
  }

  const threadId = focusedThreadId(subPath);
  const notice = (
    <>
      {query.error ? <LoadError error={query.error} /> : null}
      {snapshot.mentionsPending ? <MentionsPending /> : null}
    </>
  );
  return (
    <ArchiveConfirmProvider>
      {threadId === null ? (
        <AllBranches
          branches={branches}
          projects={snapshot.projects}
          projectNames={projectNames}
          notice={notice}
        />
      ) : (
        <OneBranch
          threadId={threadId}
          branches={branches}
          projectNames={projectNames}
          notice={notice}
        />
      )}
    </ArchiveConfirmProvider>
  );
}

function PanelBody({
  header,
  children,
}: {
  header?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="flex h-full min-h-0 flex-col">
      {header === undefined ? null : (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-border-hairline px-4 py-2">
          {header}
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        <div className="flex w-full max-w-5xl flex-col gap-5">{children}</div>
      </div>
    </div>
  );
}

interface BranchListProps {
  branches: readonly GraphBranch[];
  projectNames: ReadonlyMap<string, string>;
  notice: ReactNode;
}

function AllBranches({
  branches,
  projects,
  projectNames,
  notice,
}: BranchListProps & { projects: GraphSnapshot["projects"] }) {
  const now = useMinute();
  const relatedHeadingId = useId();
  const [filter, setFilter] = useBranchFilter();
  const applied = useDeferredValue(filter);
  const [limit, setLimit] = useState(BRANCH_PAGE_SIZE);
  const [relatedLimit, setRelatedLimit] = useState(RELATED_PAGE_SIZE);
  const search = useRelatedThreads(filter.text);
  const shown = useMemo(
    () => filterBranches(branches, applied),
    [branches, applied],
  );
  const related = useMemo(() => {
    const matching = new Set(shown.map((branch) => branch.id));
    return relatedBranches(
      filterBranches(branches, { ...applied, text: "" }).filter(
        (branch) => !matching.has(branch.id),
      ),
      search.threads,
    ).map(({ branch, matches }) => ({
      branch,
      matchedIds: new Set(matches.map(({ threadId }) => threadId)),
    }));
  }, [branches, applied, shown, search.threads]);
  const relatedNote = RELATED_NOTE[search.status];
  const nothingFound = shown.length === 0 && related.length === 0;

  return (
    <PanelBody
      header={
        <FilterBar
          filter={filter}
          projects={projects}
          onChange={(change) => {
            setFilter(change);
            setLimit(BRANCH_PAGE_SIZE);
            setRelatedLimit(RELATED_PAGE_SIZE);
          }}
        />
      }
    >
      {notice}
      {nothingFound ? (
        <EmptyState
          icon="GitBranch"
          message={
            branches.length === 0
              ? "No threads yet."
              : (relatedNote ?? "No branches match these filters.")
          }
        />
      ) : (
        <TimeHeadings className="sticky -top-4 z-20 -mt-4 -mb-4 bg-background pt-4 pb-1" />
      )}
      {shown.slice(0, limit).map((branch) => (
        <BranchSection
          key={branch.id}
          branch={branch}
          projectNames={projectNames}
          now={now}
          text={applied.text}
        />
      ))}
      {shown.length > limit ? (
        <button
          type="button"
          onClick={() => setLimit(limit + BRANCH_PAGE_SIZE)}
          className={`${QUIET_BUTTON} self-start`}
        >
          Show more branches ({shown.length - limit} left)
        </button>
      ) : null}
      {nothingFound || (relatedNote === null && related.length === 0) ? null : (
        <section
          aria-labelledby={relatedHeadingId}
          className="flex flex-col gap-5"
        >
          <h2
            id={relatedHeadingId}
            className="-mb-3 px-2 text-xs text-subtle-foreground"
          >
            Related
          </h2>
          {relatedNote === null ? null : (
            <p role="status" className="px-2 text-2xs text-muted-foreground">
              {relatedNote}
            </p>
          )}
          {related.slice(0, relatedLimit).map(({ branch, matchedIds }) => (
            <BranchSection
              key={branch.id}
              branch={branch}
              projectNames={projectNames}
              now={now}
              matchedIds={matchedIds}
            />
          ))}
          {related.length > relatedLimit ? (
            <button
              type="button"
              onClick={() => setRelatedLimit(relatedLimit + RELATED_PAGE_SIZE)}
              className={`${QUIET_BUTTON} self-start`}
            >
              Show more related branches ({related.length - relatedLimit} left)
            </button>
          ) : null}
        </section>
      )}
    </PanelBody>
  );
}

function FilterBar({
  filter,
  projects,
  onChange,
}: {
  filter: BranchFilter;
  projects: GraphSnapshot["projects"];
  onChange: (change: Partial<BranchFilter>) => void;
}) {
  const project = projects.find((entry) => entry.id === filter.projectId);
  return (
    <>
      <Input
        type="search"
        aria-label="Search threads"
        placeholder="Search threads"
        value={filter.text}
        onChange={(event) => onChange({ text: event.target.value })}
        className="h-7 w-48 text-xs"
      />
      <Select
        value={filter.projectId ?? ALL_PROJECTS}
        onValueChange={(value) =>
          onChange({ projectId: value === ALL_PROJECTS ? null : value })
        }
      >
        <SelectTrigger aria-label="Project" className="h-7 w-40 text-xs">
          <SelectValue>{project?.name ?? "All projects"}</SelectValue>
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={ALL_PROJECTS}>All projects</SelectItem>
          {projects.map(({ id, name }) => (
            <SelectItem key={id} value={id}>
              {name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <label className="flex items-center gap-1.5 text-2xs text-muted-foreground">
        <Switch
          checked={filter.openOnly}
          onCheckedChange={(openOnly) => onChange({ openOnly })}
        />
        Has open threads
      </label>
      <label className="flex items-center gap-1.5 text-2xs text-muted-foreground">
        <Switch
          checked={filter.includeUnlinked}
          onCheckedChange={(includeUnlinked) => onChange({ includeUnlinked })}
        />
        Unlinked threads
      </label>
      <div className="ml-auto">
        <LinkLegend />
      </div>
    </>
  );
}

function OneBranch({
  threadId,
  branches,
  projectNames,
  notice,
}: BranchListProps & { threadId: string }) {
  const now = useMinute();
  const navigate = useBbNavigate();
  const branch = useMemo(
    () => findBranch(branches, threadId),
    [branches, threadId],
  );
  return (
    <PanelBody
      header={
        <>
          <button
            type="button"
            onClick={() => navigate.toPluginPanel(PANEL_PATH)}
            className={`${QUIET_BUTTON} inline-flex items-center gap-1`}
          >
            <Icon name="ChevronLeft" aria-hidden="true" className="size-3" />
            All branches
          </button>
          <div className="ml-auto">
            <LinkLegend />
          </div>
        </>
      }
    >
      {notice}
      {branch === null ? (
        <EmptyState
          icon="GitBranch"
          message="This thread is not in the graph. Hidden and deleted threads are left out."
        />
      ) : (
        <>
          <TimeHeadings className="sticky -top-4 z-20 -mt-4 -mb-4 bg-background pt-4 pb-1" />
          <BranchSection
            key={branch.id}
            branch={branch}
            projectNames={projectNames}
            now={now}
            focusedId={threadId}
          />
        </>
      )}
    </PanelBody>
  );
}
