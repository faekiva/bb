import { Icon } from "@/components/ui/icon";
import { verificationBadge } from "./inbox-data.js";
import { ItemAnswers } from "./item-answers.js";
import { ItemFiling } from "./item-filing.js";
import { KIND_ICONS, KIND_SINGULAR } from "./kinds.js";
import type { AnswerActions } from "./use-answers.js";
import type { FilingActions } from "./use-filing.js";
import type { InboxItem } from "./types.js";

export interface ItemRowProps {
  item: InboxItem;
  thread?: string;
  showKind?: boolean;
  answers: AnswerActions;
  filing: FilingActions;
  onOpenThread: (threadId: string) => void;
  onOpenThreadInbox: (threadId: string) => void;
}

export function ItemRow({
  item,
  thread,
  showKind = false,
  answers,
  filing,
  onOpenThread,
  onOpenThreadInbox,
}: ItemRowProps) {
  const verification = verificationBadge(item);
  const evidence =
    item.verification === "verified"
      ? (item.verificationEvidence ?? null)
      : null;
  return (
    <li
      data-item-id={item.id}
      data-item-kind={item.kind}
      className="rounded-md border border-border-hairline bg-surface px-3 py-2"
    >
      <div className="flex items-start gap-2">
        <Icon
          name={KIND_ICONS[item.kind]}
          aria-hidden="true"
          className="mt-0.5 size-3.5 shrink-0 text-subtle-foreground"
        />
        <div className="min-w-0 flex-1">
          <p className="text-xs leading-5 text-foreground">{item.text}</p>
          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-2xs text-muted-foreground">
            {showKind ? (
              <span className="text-subtle-foreground">
                {KIND_SINGULAR[item.kind]}
              </span>
            ) : null}
            {thread === undefined ? null : (
              <button
                type="button"
                onClick={() => {
                  onOpenThreadInbox(item.threadId);
                }}
                className="max-w-48 truncate rounded-sm underline-offset-2 hover:text-foreground hover:underline focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
              >
                {thread}
              </button>
            )}
            {item.blocking ? (
              <span className="text-attention-foreground">Blocking</span>
            ) : null}
            {verification === null ? null : (
              <span
                data-verification={item.verification}
                className="inline-flex items-center gap-1"
              >
                <Icon
                  name={verification.icon}
                  aria-hidden="true"
                  className={
                    item.verification === "verifying"
                      ? "size-3 animate-spin"
                      : "size-3"
                  }
                />
                {verification.label}
              </span>
            )}
          </div>
          {evidence === null ? null : (
            <p
              data-verification-evidence
              className="mt-1 text-2xs leading-4 text-subtle-foreground"
            >
              {evidence}
            </p>
          )}
          {item.kind === "pr" && item.detail !== undefined ? (
            <p
              data-pr-state
              className="mt-1 text-2xs leading-4 text-subtle-foreground"
            >
              {item.detail}
            </p>
          ) : null}
          <ItemAnswers item={item} actions={answers} />
          {item.kind === "find" ? (
            <ItemFiling item={item} actions={filing} />
          ) : null}
        </div>
        <button
          type="button"
          aria-label={`Open thread ${thread ?? item.threadId}`}
          onClick={() => {
            onOpenThread(item.threadId);
          }}
          className="mt-0.5 inline-flex size-5 shrink-0 items-center justify-center rounded-sm text-subtle-foreground transition-colors hover:bg-state-hover hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
        >
          <Icon name="ArrowUpRight" aria-hidden="true" className="size-3" />
        </button>
      </div>
    </li>
  );
}
