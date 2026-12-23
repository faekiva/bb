import { describe, expect, it } from "vitest";
import {
  buildBranches,
  filterBranches,
  findBranch,
  handoffSource,
  type BranchFilter,
} from "../src/graph.js";
import { link, thread } from "./fixtures.js";

const ANY: BranchFilter = {
  text: "",
  projectId: null,
  openOnly: false,
  includeUnlinked: true,
};

describe("handoffSource", () => {
  it("given a prompt that opens with a handoff, returns the source thread", () => {
    expect(handoffSource("Continue from @thread:thr_abc123 (47% used)")).toBe(
      "thr_abc123",
    );
  });

  it("given a prompt that only quotes a handoff later on, returns nothing", () => {
    expect(
      handoffSource("I ran it with 'Continue from @thread:thr_abc123'"),
    ).toBeNull();
  });
});

describe("buildBranches", () => {
  it("given a chain of different link kinds, when built, then all of it is one branch named after its oldest thread", () => {
    const branches = buildBranches(
      [thread("a", 1), thread("b", 2), thread("c", 3), thread("d", 4)],
      [link("a", "b"), link("b", "c", "handoff"), link("d", "a", "mention")],
    );

    expect(branches).toHaveLength(1);
    expect(branches[0]).toMatchObject({ id: "a", title: "Title a" });
    expect(branches[0]!.threads.map(({ id }) => id)).toEqual([
      "d",
      "c",
      "b",
      "a",
    ]);
  });

  it("given an old root that was used again, when built, then its branch comes first and its rows stay in creation order", () => {
    const [first, second] = buildBranches(
      [
        thread("a", 1, { lastActiveAt: 20 }),
        thread("b", 3),
        thread("c", 2),
        thread("d", 9),
      ],
      [link("a", "b"), link("c", "d")],
    );

    expect(first).toMatchObject({ id: "a", freshest: { id: "a" } });
    expect(first!.threads.map(({ id }) => id)).toEqual(["b", "a"]);
    expect(second).toMatchObject({ id: "c", freshest: { id: "d" } });
  });

  it("given a thread that has been running for a while, when built, then it is fresher than one that just finished", () => {
    const [branch] = buildBranches(
      [
        thread("a", 1, { status: "active", lastActiveAt: 5 }),
        thread("b", 2, { lastActiveAt: 9 }),
      ],
      [link("a", "b")],
    );

    expect(branch!.freshest.id).toBe("a");
  });

  it("given a child that also mentions its parent, when built, then the pair keeps only the child link", () => {
    const [branch] = buildBranches(
      [thread("a", 1), thread("b", 2)],
      [link("b", "a", "mention"), link("a", "b", "child")],
    );

    expect(branch!.links).toEqual([link("a", "b", "child")]);
  });

  it("given links to itself or to a thread that is gone, when built, then they are dropped", () => {
    const [branch] = buildBranches(
      [thread("a", 1)],
      [link("a", "a", "mention"), link("deleted", "a")],
    );

    expect(branch!.links).toEqual([]);
  });
});

describe("filterBranches", () => {
  const branches = buildBranches(
    [
      thread("a", 1, { title: "Fix the lock" }),
      thread("b", 2, { projectId: "proj_b", archived: true }),
      thread("c", 3, { archived: true }),
      thread("d", 4, { archived: true }),
      thread("lone", 5),
    ],
    [link("a", "b"), link("c", "d")],
  );
  const idsWith = (filter: Partial<BranchFilter>) =>
    filterBranches(branches, { ...ANY, ...filter }).map(({ id }) => id);

  it("hides threads without links unless they are asked for", () => {
    expect(idsWith({ includeUnlinked: false })).toEqual(["c", "a"]);
    expect(idsWith({})).toEqual(["lone", "c", "a"]);
  });

  it("keeps a branch when any of its threads is in the project", () => {
    expect(idsWith({ projectId: "proj_b" })).toEqual(["a"]);
  });

  it("drops a branch whose threads are all archived when only open ones are wanted", () => {
    expect(idsWith({ openOnly: true })).toEqual(["lone", "a"]);
  });

  it("matches text against titles without case, and against whole ids", () => {
    expect(idsWith({ text: " LOCK " })).toEqual(["a"]);
    expect(idsWith({ text: "d" })).toEqual(["c"]);
  });
});

describe("findBranch", () => {
  it("finds the branch that holds a thread, and nothing for an unknown one", () => {
    const branches = buildBranches(
      [thread("a", 1), thread("b", 2)],
      [link("a", "b")],
    );
    expect(findBranch(branches, "b")?.id).toBe("a");
    expect(findBranch(branches, "zzz")).toBeNull();
  });
});
