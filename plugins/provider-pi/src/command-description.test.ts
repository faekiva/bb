import { describe, expect, it } from "vitest";
import { parsePiCommandDescription } from "./command-description.js";

describe("pi command description", () => {
  it("lifts a leading comment line into the description and out of the command", () => {
    expect(
      parsePiCommandDescription(
        "# Run the @bb/server tests\npnpm exec turbo run test --filter=@bb/server",
      ),
    ).toEqual({
      command: "pnpm exec turbo run test --filter=@bb/server",
      description: "Run the @bb/server tests",
    });
  });

  it("keeps a multi-line command under its description", () => {
    expect(
      parsePiCommandDescription(
        "#  Check the fork policy \ngit log -3\ngit status",
      ),
    ).toEqual({
      command: "git log -3\ngit status",
      description: "Check the fork policy",
    });
  });

  it("leaves a command without a description line untouched", () => {
    const command = "git status --short";

    expect(parsePiCommandDescription(command)).toEqual({
      command,
      description: null,
    });
  });

  it("leaves a multi-line command whose first line is not a description comment", () => {
    const command = "pnpm install\npnpm test";

    expect(parsePiCommandDescription(command)).toEqual({
      command,
      description: null,
    });
  });

  it("leaves a shebang line as part of the command", () => {
    const command = "#!/bin/bash\nset -e\npnpm test";

    expect(parsePiCommandDescription(command)).toEqual({
      command,
      description: null,
    });
  });

  it("keeps a comment that is the whole command", () => {
    const command = "# nothing to do here";

    expect(parsePiCommandDescription(command)).toEqual({
      command,
      description: null,
    });
  });

  it("ignores a description longer than one title line", () => {
    const command = `# ${"x".repeat(200)}\npnpm test`;

    expect(parsePiCommandDescription(command)).toEqual({
      command,
      description: null,
    });
  });

  it("strips the blank lines between a description and its command", () => {
    expect(
      parsePiCommandDescription("# Build both packages\n\n\npnpm build"),
    ).toEqual({
      command: "pnpm build",
      description: "Build both packages",
    });
  });
});
