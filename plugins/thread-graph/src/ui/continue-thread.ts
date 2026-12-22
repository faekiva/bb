import type { BbNavigate, PluginBrowserBbSdk } from "@get-bb/plugin-sdk/app";
import type { GraphThread } from "../graph.js";

export async function continueInNewThread(
  sdk: { threads: Pick<PluginBrowserBbSdk["threads"], "get"> },
  navigate: Pick<BbNavigate, "toCompose">,
  thread: Pick<GraphThread, "id" | "projectId">,
): Promise<void> {
  const source = await sdk.threads
    .get({ threadId: thread.id })
    .catch(() => null);
  navigate.toCompose({
    projectId: thread.projectId,
    initialPrompt: `Continue from @thread:${thread.id} `,
    focusPrompt: true,
    ...(source === null
      ? {}
      : { placement: { sectionId: source.sectionId, pinned: false } }),
    ...(source?.environmentId ? { environmentId: source.environmentId } : {}),
  });
}
