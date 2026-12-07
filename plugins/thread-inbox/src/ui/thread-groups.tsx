import { ItemRow } from "./item-row.js";
import { type ThreadItems, statusLine } from "./inbox-data.js";
import { PressButton } from "./press-button.js";
import type { AnswerActions } from "./use-answers.js";
import type { FilingActions } from "./use-filing.js";
import type { ThreadActions } from "./use-press.js";

export interface ThreadGroupsProps {
  nodes: readonly ThreadItems[];
  answers: AnswerActions;
  filing: FilingActions;
  actions?: ThreadActions;
  onOpenThread: (threadId: string) => void;
  onOpenThreadInbox: (threadId: string) => void;
}

export function ThreadGroups({
  nodes,
  answers,
  filing,
  actions,
  onOpenThread,
  onOpenThreadInbox,
}: ThreadGroupsProps) {
  return (
    <ul className="space-y-3">
      {nodes.map((node) => (
        <ThreadGroup
          key={node.thread.id}
          node={node}
          answers={answers}
          filing={filing}
          {...(actions === undefined ? {} : { actions })}
          onOpenThread={onOpenThread}
          onOpenThreadInbox={onOpenThreadInbox}
        />
      ))}
    </ul>
  );
}

interface ThreadGroupProps extends Omit<ThreadGroupsProps, "nodes"> {
  node: ThreadItems;
}

function ThreadGroup({
  node,
  answers,
  filing,
  actions,
  onOpenThread,
  onOpenThreadInbox,
}: ThreadGroupProps) {
  const status = statusLine(node.items);
  const offers = node.items.some((item) => item.kind === "offer");
  return (
    <li data-thread-group={node.thread.id} className="space-y-2">
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <button
          type="button"
          onClick={() => {
            onOpenThreadInbox(node.thread.id);
          }}
          className="max-w-72 truncate rounded-sm text-xs font-medium text-foreground hover:underline focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
        >
          {node.thread.title}
        </button>
        <span className="text-2xs text-muted-foreground">
          {node.items.length === 0
            ? "nothing waiting"
            : `${String(node.items.length)} open`}
        </span>
        {status === null ? null : (
          <span className="min-w-0 truncate text-2xs text-muted-foreground">
            {status}
          </span>
        )}
        {offers && actions !== undefined ? (
          <PressButton
            threadId={node.thread.id}
            action="nudge"
            label="Nudge"
            hint="Send this thread one message asking it to pick the offer back up."
            actions={actions}
          />
        ) : null}
      </div>
      {node.items.length === 0 ? null : (
        <ul className="space-y-1.5">
          {node.items.map((item) => (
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
      {node.children.length === 0 ? null : (
        <div className="ml-3 border-l border-border-hairline pl-3">
          <ThreadGroups
            nodes={node.children}
            answers={answers}
            filing={filing}
            {...(actions === undefined ? {} : { actions })}
            onOpenThread={onOpenThread}
            onOpenThreadInbox={onOpenThreadInbox}
          />
        </div>
      )}
    </li>
  );
}
