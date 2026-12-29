import { describe, expect, it } from "vitest";
import { excerptOf } from "./excerpt.js";

const header = "[Session: Continue from thr_1\n\n1. yes | 2026-12-27 | bb]\n\n";

describe("the excerpt of a found conversation", () => {
  it("shows what the agent said, without the header, markup or tool calls", () => {
    expect(
      excerptOf(
        `${header}[Response]\nUser: fix it\n\nAssistant: **Phone alerts** arrive again, see [the PR](https://x.test).\n\n[Tool calls]\nbash $ rg alerts`,
        "phone alerts",
      ),
    ).toBe("Phone alerts arrive again, see the PR.");
  });

  it("shows what the person asked when that is where the words are", () => {
    expect(
      excerptOf(
        `${header}User: my phone alerts stopped\n\nAssistant: Looking now.`,
        "phone alerts",
      ),
    ).toBe("my phone alerts stopped");
  });

  it("opens near the matching words of a long message and says it was cut", () => {
    const excerpt = excerptOf(
      `${header}Assistant: ${"filler text ".repeat(60)}the embedder is slow ${"more words ".repeat(60)}`,
      "why is the embedder slow",
    );
    expect(excerpt).toContain("the embedder is slow");
    expect(excerpt).toMatch(/^….*…$/u);
    expect(excerpt.length).toBeLessThan(245);
  });

  it("starts at the beginning when no word matches", () => {
    expect(excerptOf(`${header}User: hello there`, "zebra")).toBe(
      "hello there",
    );
  });
});
