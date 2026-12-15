import { describe, expect, it } from "vitest";
import { getProject } from "@bb/db";
import { readJson } from "../helpers/json.js";
import {
  seedHostSession,
  seedPrimaryHost,
  seedProjectWithSource,
} from "../helpers/seed.js";
import { withTestHarness, type TestAppHarness } from "../helpers/test-app.js";

function seedProject(harness: TestAppHarness) {
  const { host } = seedHostSession(harness.deps, {
    id: "host-workspace-environment",
  });
  seedPrimaryHost(harness.deps, host.id);
  const { project } = seedProjectWithSource(harness.deps, {
    hostId: host.id,
    path: "/work/workspace-environment",
  });
  return project;
}

function patchWorkspaceEnvironment(
  harness: TestAppHarness,
  projectId: string,
  workspaceEnvironment: string,
) {
  return harness.app.request(`/api/v1/projects/${projectId}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ workspaceEnvironment }),
  });
}

describe("a project's workspace environment setting", () => {
  it("starts at auto and can be turned off and back on", async () => {
    await withTestHarness(async (harness) => {
      const project = seedProject(harness);

      expect(
        await readJson(
          await harness.app.request(`/api/v1/projects/${project.id}`),
        ),
      ).toMatchObject({ workspaceEnvironment: "auto" });

      expect(
        await readJson(await patchWorkspaceEnvironment(harness, project.id, "off")),
      ).toMatchObject({ workspaceEnvironment: "off" });
      expect(getProject(harness.db, project.id)?.workspaceEnvironment).toBe(
        "off",
      );

      expect(
        await readJson(
          await patchWorkspaceEnvironment(harness, project.id, "auto"),
        ),
      ).toMatchObject({ workspaceEnvironment: "auto" });
    });
  });

  it("rejects a value it does not know", async () => {
    await withTestHarness(async (harness) => {
      const project = seedProject(harness);

      const response = await patchWorkspaceEnvironment(
        harness,
        project.id,
        "sometimes",
      );

      expect(response.status).toBe(400);
      expect(getProject(harness.db, project.id)?.workspaceEnvironment).toBe(
        "auto",
      );
    });
  });
});
