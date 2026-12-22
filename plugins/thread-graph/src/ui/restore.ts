import {
  experimental_showErrorToast,
  type PluginBrowserBbSdk,
} from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";

type RestoreSdk = {
  threads: Pick<
    PluginBrowserBbSdk["threads"],
    "get" | "unarchive" | "restoreEnvironment"
  >;
  environments: Pick<PluginBrowserBbSdk["environments"], "get">;
};

export async function restoreThread(
  sdk: RestoreSdk,
  { id, archived }: { id: string; archived: boolean },
): Promise<void> {
  try {
    if (archived) await sdk.threads.unarchive({ threadId: id });
  } catch (error) {
    experimental_showErrorToast({
      error,
      fallbackMessage: "Failed to unarchive thread.",
    });
    return;
  }
  try {
    const thread = await sdk.threads.get({ threadId: id });
    if (thread.canRestoreEnvironment) {
      await sdk.threads.restoreEnvironment({ threadId: id });
      return;
    }
    if (thread.environmentId === null) return;
    const environment = await sdk.environments.get({
      environmentId: thread.environmentId,
    });
    if (environment.status === "destroyed") {
      toast.warning(
        archived
          ? "Thread unarchived, but its environment can't be restored."
          : "This thread's environment can't be restored.",
      );
    }
  } catch (error) {
    experimental_showErrorToast({
      error,
      fallbackMessage: archived
        ? "Thread unarchived, but its environment could not be restored."
        : "Failed to restore environment.",
    });
  }
}
