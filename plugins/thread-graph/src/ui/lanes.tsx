import type { SVGProps } from "react";
import type { LinkKind } from "../graph.js";
import type { LaneRow, LaneSegment } from "../layout.js";

const LANE_WIDTH = 14;
const ROW_HEIGHT = 28;
const MIDDLE = ROW_HEIGHT / 2;
const UNITS_PER_REM = 16;
const DASH_PERIOD = MIDDLE / 2;
const DOT_PERIOD = MIDDLE / 4;
const DOT_LENGTH = 0.1;

const LINE_STYLE: Record<LinkKind, SVGProps<SVGPathElement>> = {
  handoff: { strokeWidth: 3 },
  child: { strokeWidth: 1.5 },
  fork: { strokeWidth: 1.5, strokeDasharray: `3.5 ${DASH_PERIOD - 3.5}` },
  mention: {
    strokeWidth: 1.75,
    strokeDasharray: `${DOT_LENGTH} ${DOT_PERIOD - DOT_LENGTH}`,
  },
};

const LEGEND: { kind: LinkKind; label: string }[] = [
  { kind: "handoff", label: "Handoff" },
  { kind: "child", label: "Child" },
  { kind: "fork", label: "Fork" },
  { kind: "mention", label: "Mention" },
];

function laneColor(color: number): string {
  return `var(--ansi-${color + 1})`;
}

function laneX(column: number): number {
  return column * LANE_WIDTH + LANE_WIDTH / 2;
}

function segmentPath(segment: LaneSegment, start: number, end: number): string {
  const from = laneX(segment.from);
  const to = laneX(segment.to);
  if (from === to) return `M${from} ${start}V${end}`;
  const bend = (start + end) / 2;
  return `M${from} ${start}C${from} ${bend} ${to} ${bend} ${to} ${end}`;
}

function Segments({
  segments,
  start,
  end,
}: {
  segments: readonly LaneSegment[];
  start: number;
  end: number;
}) {
  return segments.map((segment) => (
    <path
      key={`${segment.from}-${segment.to}-${segment.kind}`}
      data-link-kind={segment.kind}
      d={segmentPath(segment, start, end)}
      fill="none"
      stroke={laneColor(segment.color)}
      strokeLinecap="round"
      {...LINE_STYLE[segment.kind]}
    />
  ));
}

export function Lanes({
  row,
  laneCount,
  hollow,
}: {
  row: LaneRow;
  laneCount: number;
  hollow: boolean;
}) {
  const width = laneCount * LANE_WIDTH;
  return (
    <svg
      aria-hidden="true"
      viewBox={`0 0 ${width} ${ROW_HEIGHT}`}
      className="h-7 shrink-0"
      style={{ width: `${width / UNITS_PER_REM}rem` }}
    >
      <Segments segments={row.top} start={0} end={MIDDLE} />
      <Segments segments={row.bottom} start={MIDDLE} end={ROW_HEIGHT} />
      <circle
        cx={laneX(row.column)}
        cy={MIDDLE}
        r={4}
        strokeWidth={2}
        stroke={laneColor(row.color)}
        fill={hollow ? "var(--background)" : laneColor(row.color)}
      />
    </svg>
  );
}

export function LinkLegend() {
  return (
    <ul
      aria-label="Line styles"
      className="flex flex-wrap items-center gap-x-3 gap-y-1 text-2xs text-muted-foreground"
    >
      {LEGEND.map(({ kind, label }) => (
        <li key={kind} className="flex items-center gap-1.5">
          <svg aria-hidden="true" viewBox="0 0 20 6" className="h-1.5 w-5">
            <path
              d="M2 3H18"
              fill="none"
              stroke="currentColor"
              strokeLinecap="round"
              {...LINE_STYLE[kind]}
            />
          </svg>
          {label}
        </li>
      ))}
    </ul>
  );
}
