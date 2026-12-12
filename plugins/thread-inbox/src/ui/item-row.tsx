import { ActivityMotion } from "@/components/ui/activity-motion";
import { Icon } from "@/components/ui/icon";
import { PR_PHASE_LABELS } from "../prs/types.js";
import { formatWhen } from "./events.js";
import {
  verificationBadge,
  verificationEvidence,
  verificationEvidenceLabel,
} from "./inbox-data.js";
import { ItemAnswers } from "./item-answers.js";
import { ItemFiling } from "./item-filing.js";
import { isAnswerableKind, KIND_ICONS, KIND_SINGULAR } from "./kinds.js";
import { PrActions } from "./pr-actions.js";
import type { InboxItem } from "./types.js";
import type { AnswerActions } from "./use-answers.js";
import type { FilingActions } from "./use-filing.js";
import type { PrActionSource } from "./use-prs.js";

export interface ItemRowProps {
  item: InboxItem;
  thread?: string;
  showKind?: boolean;
  answers: AnswerActions;
  filing: FilingActions;
  prs: PrActionSource;
  onOpenThread: (threadId: string) => void;
  onOpenThreadInbox: (threadId: string) => void;
  onOpenPrs: () => void;
}

export function ItemRow({
  item,
  thread,
  showKind = false,
  answers,
  filing,
  prs,
  onOpenThread,
  onOpenThreadInbox,
  onOpenPrs,
}: ItemRowProps) {
  const verification = verificationBadge(item);
  const evidence = verificationEvidence(item);
  const evidenceLabel =
    evidence === null ? null : verificationEvidenceLabel(item.verification);
  const answerable = isAnswerableKind(item.kind);
  const detail = answerable ? (item.detail ?? null) : null;
  const pr = item.kind === "pr" ? prs.entryFor(item.id) : undefined;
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
          {detail === null ? null : (
            <p
              data-item-detail
              className="mt-0.5 line-clamp-2 text-2xs leading-4 text-muted-foreground"
            >
              {detail}
            </p>
          )}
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
                title={verification.note}
                className="inline-flex items-center gap-1"
              >
                <ActivityMotion
                  motion="spin"
                  active={item.verification === "verifying"}
                  icon={verification.icon}
                  iconClassName="size-3"
                  aria-hidden
                />
                {verification.label}
              </span>
            )}
            <span data-item-age>opened {formatWhen(item.createdAt)}</span>
          </div>
          {evidence === null ? null : (
            <p
              data-verification-evidence
              data-verification-evidence-state={item.verification}
              className="mt-1 text-2xs leading-4 text-subtle-foreground"
            >
              {evidenceLabel === null ? null : (
                <span className="text-foreground">{evidenceLabel} </span>
              )}
              {evidence}
            </p>
          )}
          {item.kind === "pr" ? (
            <div className="mt-2 flex flex-col gap-1.5" data-item-pr={item.id}>
              {item.detail === undefined ? null : (
                <p
                  data-pr-state
                  className="text-2xs leading-4 text-subtle-foreground"
                >
                  {item.detail}
                </p>
              )}
              {pr === undefined ? (
                <p data-pr-route className="text-2xs text-subtle-foreground">
                  Its state and actions are on the PRs tab.
                </p>
              ) : (
                <>
                  <p
                    data-pr-phase={pr.phase}
                    className="text-2xs text-muted-foreground"
                  >
                    {PR_PHASE_LABELS[pr.phase]}
                  </p>
                  <ul
                    data-pr-reasons
                    className="list-inside list-disc text-2xs leading-4 text-subtle-foreground"
                  >
                    {pr.reasons.map((reason) => (
                      <li key={reason}>{reason}</li>
                    ))}
                  </ul>
                  <PrActions entry={pr} press={prs.press} />
                </>
              )}
              <button
                type="button"
                data-open-prs
                onClick={onOpenPrs}
                className="inline-flex w-fit items-center gap-1 rounded-sm text-2xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
              >
                <Icon name="GitPullRequest" aria-hidden="true" className="size-3" />
                Open the PRs tab
              </button>
            </div>
          ) : null}
          {answerable ? <ItemAnswers item={item} actions={answers} /> : null}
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
