import { describe, expect, it } from "vitest";
import type { GraphLink, GraphThread } from "../src/graph.js";
import { LANE_COLOR_COUNT, layoutLanes } from "../src/layout.js";
import { link, thread } from "./fixtures.js";

function newestToOldest(...ids: string[]): GraphThread[] {
  return ids.map((id, index) => thread(id, ids.length - index));
}

function expectConnected(threads: GraphThread[], links: GraphLink[]) {
  const rows = layoutLanes(threads, links, "seed");
  rows.forEach((row, index) => {
    const above = new Set(
      (rows[index - 1]?.bottom ?? []).map((segment) => segment.to),
    );
    const below = new Set(row.top.map((segment) => segment.from));
    expect(below).toEqual(above);
  });
  expect(rows.at(-1)?.bottom ?? []).toEqual([]);
  return rows;
}

describe("layoutLanes", () => {
  it("given a straight chain, when laid out, then every thread sits in one lane of one color", () => {
    const rows = expectConnected(newestToOldest("c", "b", "a"), [
      link("a", "b"),
      link("b", "c"),
    ]);

    expect(rows.map(({ column }) => column)).toEqual([0, 0, 0]);
    expect(new Set(rows.map(({ color }) => color)).size).toBe(1);
    expect(rows.map(({ width }) => width)).toEqual([1, 1, 1]);
  });

  it("given two children of one parent, when laid out, then the lanes run apart and join at the parent", () => {
    const rows = expectConnected(newestToOldest("child2", "child1", "root"), [
      link("root", "child1"),
      link("root", "child2"),
    ]);

    expect(rows.map(({ column }) => column)).toEqual([0, 1, 0]);
    expect(rows[2]!.top).toEqual([expect.objectContaining({ from: 0, to: 0 })]);
    expect(rows[1]!.bottom.map(({ from, to }) => [from, to])).toEqual([
      [0, 0],
      [1, 0],
    ]);
  });

  it("given a thread that reaches two older ones, when laid out, then it opens a lane for each and keeps each kind", () => {
    const rows = expectConnected(newestToOldest("c", "b", "a"), [
      link("b", "c", "handoff"),
      link("a", "c", "mention"),
    ]);

    expect(rows[0]!.bottom).toEqual([
      expect.objectContaining({ from: 0, to: 0, kind: "handoff" }),
      expect.objectContaining({ from: 0, to: 1, kind: "mention" }),
    ]);
    expect(rows[2]!.column).toBe(1);
  });

  it("given an older thread that links to a newer one, when laid out, then the line still runs between them", () => {
    const rows = expectConnected(newestToOldest("b", "a"), [
      link("b", "a", "mention"),
    ]);

    expect(rows[0]!.bottom).toHaveLength(1);
    expect(rows[1]!.top).toHaveLength(1);
  });

  it("given a dense graph, when laid out, then every lane stays connected and every color is in range", () => {
    const threads = newestToOldest(
      ...Array.from({ length: 40 }, (_, index) => `t${39 - index}`),
    );
    const links = threads.flatMap((_, index) =>
      index === 0
        ? []
        : [
            link(`t${Math.floor(index / 3)}`, `t${index}`),
            link(`t${(index * 7) % index}`, `t${index}`, "mention" as const),
          ],
    );
    const rows = expectConnected(threads, links);

    for (const { color, top, bottom } of rows) {
      for (const value of [color, ...top, ...bottom].map((entry) =>
        typeof entry === "number" ? entry : entry.color,
      )) {
        expect(value).toBeGreaterThanOrEqual(0);
        expect(value).toBeLessThan(LANE_COLOR_COUNT);
      }
    }
  });
});
