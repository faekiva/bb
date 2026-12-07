import type { BbPluginApi } from "@get-bb/plugin-sdk";

export interface ThreadWorkspace {
  readonly path: string;
  readonly hostId: string;
  readonly branchName: string | null;
  readonly defaultBranch: string | null;
}

export interface WorkspaceSource {
  workspaceFor(threadId: string): Promise<ThreadWorkspace | null>;
}

type Environment = Awaited<
  ReturnType<BbPluginApi["sdk"]["environments"]["get"]>
>;
type EnvironmentHolder = NonNullable<Environment["heldBy"]>;

const HELD_ENVIRONMENT_LIMIT = 20;

function usable(environment: Environment): ThreadWorkspace | null {
  if (environment.status !== "ready" || environment.path === null) return null;
  return {
    path: environment.path,
    hostId: environment.hostId,
    branchName: environment.branchName,
    defaultBranch: environment.defaultBranch,
  };
}

export function createSdkWorkspaceSource(
  bb: Pick<BbPluginApi, "sdk">,
): WorkspaceSource {
  return {
    async workspaceFor(threadId: string): Promise<ThreadWorkspace | null> {
      const thread = await bb.sdk.threads.get({ threadId });
      if (thread.environmentId !== null) {
        const own = usable(
          await bb.sdk.environments.get({
            environmentId: thread.environmentId,
          }),
        );
        if (own !== null) return own;
      }
      const holder: EnvironmentHolder = `thread:${threadId}`;
      const held = await bb.sdk.environments.list({
        heldBy: holder,
        limit: HELD_ENVIRONMENT_LIMIT,
      });
      for (const environment of held) {
        const workspace = usable(environment);
        if (workspace !== null) return workspace;
      }
      return null;
    },
  };
}
