import type { GraphLink, GraphThread, LinkKind } from "./graph.js";

export const LANE_COLOR_COUNT = 6;

export interface LaneSegment {
  from: number;
  to: number;
  kind: LinkKind;
  color: number;
}

export interface LaneRow {
  threadId: string;
  column: number;
  color: number;
  top: LaneSegment[];
  bottom: LaneSegment[];
  width: number;
}

interface Lane {
  target: string;
  kind: LinkKind;
  color: number;
}

function hash(text: string): number {
  let value = 0;
  for (let index = 0; index < text.length; index += 1) {
    value = (value * 31 + text.charCodeAt(index)) >>> 0;
  }
  return value;
}

function firstFree(lanes: readonly (Lane | null)[]): number {
  const index = lanes.indexOf(null);
  return index === -1 ? lanes.length : index;
}

function olderNeighbours(
  threads: readonly GraphThread[],
  links: readonly GraphLink[],
): Map<string, { target: string; kind: LinkKind; row: number }[]> {
  const rows = new Map(threads.map((thread, index) => [thread.id, index]));
  const result = new Map<
    string,
    { target: string; kind: LinkKind; row: number }[]
  >();
  for (const link of links) {
    const fromRow = rows.get(link.from);
    const toRow = rows.get(link.to);
    if (fromRow === undefined || toRow === undefined || fromRow === toRow) {
      continue;
    }
    const upper = fromRow < toRow ? link.from : link.to;
    const target = fromRow < toRow ? link.to : link.from;
    const entries = result.get(upper) ?? [];
    entries.push({ target, kind: link.kind, row: Math.max(fromRow, toRow) });
    result.set(upper, entries);
  }
  for (const entries of result.values()) {
    entries.sort((left, right) => left.row - right.row);
  }
  return result;
}

export function layoutLanes(
  threads: readonly GraphThread[],
  links: readonly GraphLink[],
  seed: string,
): LaneRow[] {
  const neighbours = olderNeighbours(threads, links);
  const colorOffset = hash(seed);
  const colorOf = (column: number) => (colorOffset + column) % LANE_COLOR_COUNT;
  const lanes: (Lane | null)[] = [];

  return threads.map((thread) => {
    const awaiting = lanes.findIndex((lane) => lane?.target === thread.id);
    const column = awaiting === -1 ? firstFree(lanes) : awaiting;
    const color = lanes[column]?.color ?? colorOf(column);
    const top: LaneSegment[] = [];
    const bottom: LaneSegment[] = [];

    lanes.forEach((lane, index) => {
      if (lane === null) return;
      const { kind, color: laneColor } = lane;
      if (lane.target === thread.id) {
        top.push({ from: index, to: column, kind, color: laneColor });
        lanes[index] = null;
        return;
      }
      top.push({ from: index, to: index, kind, color: laneColor });
      bottom.push({ from: index, to: index, kind, color: laneColor });
    });

    for (const { target, kind } of neighbours.get(thread.id) ?? []) {
      let index = lanes.findIndex(
        (lane) => lane?.target === target && lane.kind === kind,
      );
      if (index === -1) {
        index = (lanes[column] ?? null) === null ? column : firstFree(lanes);
        while (lanes.length < index) lanes.push(null);
        lanes[index] = {
          target,
          kind,
          color: index === column ? color : colorOf(index),
        };
      }
      bottom.push({
        from: column,
        to: index,
        kind,
        color: lanes[index]?.color ?? color,
      });
    }

    while (lanes.length > 0 && lanes[lanes.length - 1] === null) lanes.pop();

    const width =
      1 +
      Math.max(
        column,
        ...top.map((segment) => Math.max(segment.from, segment.to)),
        ...bottom.map((segment) => Math.max(segment.from, segment.to)),
      );
    return { threadId: thread.id, column, color, top, bottom, width };
  });
}
