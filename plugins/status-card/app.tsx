import type { ReactNode } from "react";
import { Shell } from "@get-bb/plugin";
import { definePlugin } from "@get-bb/plugin/app";
import type { CodeFenceRendererProps } from "@get-bb/plugin/experimental-ui";
import { Markdown } from "@get-bb/plugin/ui";
import { Icon } from "@/components/ui/icon";
import { isCompleteStatusCard, parseStatusCard } from "./card.js";

const TONE = {
  yes: {
    border: "border-success/40",
    row: "border-success/25 bg-success/10",
    pill: "bg-success/20 text-success-foreground",
    icon: "CircleCheck",
    label: "Yes",
  },
  no: {
    border: "border-warning/40",
    row: "border-warning/25 bg-warning/10",
    pill: "bg-warning/20 text-warning-text",
    icon: "AlertCircle",
    label: "No",
  },
  pending: {
    border: "border-border",
    row: "border-border",
    pill: "",
    icon: null,
    label: null,
  },
} as const;

function Row({
  label,
  className,
  children,
}: {
  label: string;
  className: string;
  children: ReactNode;
}) {
  return (
    <div
      className={`grid grid-cols-1 gap-x-4 gap-y-0.5 px-3.5 @md:grid-cols-[11rem_minmax(0,1fr)] ${className}`}
    >
      <dt className="text-xs leading-5 text-muted-foreground">{label}</dt>
      <dd className="m-0 min-h-5 min-w-0 text-sm leading-5 text-foreground">
        {children}
      </dd>
    </div>
  );
}

function StatusCardFence({ code, status, Original }: CodeFenceRendererProps) {
  const card = parseStatusCard(code);
  if (status !== "streaming" && !isCompleteStatusCard(card)) {
    return <Original />;
  }
  const tone =
    TONE[card.verified === null ? "pending" : card.verified ? "yes" : "no"];
  return (
    <div className="@container my-3">
      <dl
        aria-label="Status card"
        className={`m-0 overflow-hidden rounded-lg border bg-surface-raised-solid ${tone.border}`}
      >
        <Row label="Change made" className="pt-2.5 pb-1">
          <Markdown content={card.change} />
        </Row>
        <Row label="Goal of change" className="pt-1 pb-2.5">
          <div className="font-medium">
            <Markdown content={card.goal} />
          </div>
        </Row>
        <Row
          label="Verified to accomplish goal?"
          className={`border-t py-2.5 ${tone.row}`}
        >
          {tone.icon === null ? null : (
            <div className="flex items-start gap-2">
              <span
                className={`inline-flex h-5 shrink-0 items-center gap-1 rounded-full px-2 text-xs font-semibold ${tone.pill}`}
              >
                <Icon name={tone.icon} aria-hidden className="size-3" />
                {tone.label}
              </span>
              <div className="min-w-0">
                <Markdown content={card.evidence} />
              </div>
            </div>
          )}
        </Row>
      </dl>
    </div>
  );
}

export default definePlugin({
  inject: [Shell],
  apply(ctx) {
    ctx.shell.codeFenceRenderer.add({
      id: "status-card",
      languages: ["status-card"],
      component: StatusCardFence,
    });
  },
});
