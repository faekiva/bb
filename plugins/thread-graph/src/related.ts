import {
  experimental_BbHttpError as BbHttpError,
  type BbPluginApi,
} from "@get-bb/plugin-sdk";
import type { RelatedThreads } from "./rpc.js";

const RESULTS_PER_GROUP = 50;

export async function findRelatedThreads(
  search: BbPluginApi["sdk"]["threads"]["search"],
  text: string,
  signal: AbortSignal,
): Promise<RelatedThreads> {
  try {
    const { active, archived } = await search({
      query: text,
      mode: "semantic",
      limitPerGroup: RESULTS_PER_GROUP,
      signal,
    });
    return {
      status: "found",
      threads: [...active.results, ...archived.results].map(
        ({ thread, similarity = 0 }) => ({ threadId: thread.id, similarity }),
      ),
    };
  } catch (error) {
    if (error instanceof BbHttpError && error.code === "not_configured") {
      return { status: "off" };
    }
    throw error;
  }
}
