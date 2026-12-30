import { experimental_useRpcQuery as useRpcQuery } from "@get-bb/plugin-sdk/app";
import { useEffect, useState } from "react";
import type { RelatedThread } from "../graph.js";
import { threadGraphRpcContract } from "../rpc.js";

const SETTLE_MS = 600;
const LEAST_CHARACTERS = 2;
const NONE: readonly RelatedThread[] = [];

export interface RelatedSearch {
  status: "idle" | "loading" | "failed";
  threads: readonly RelatedThread[];
}

export function useRelatedThreads(text: string): RelatedSearch {
  const wanted = text.trim();
  const [settled, setSettled] = useState(wanted);
  useEffect(() => {
    if (wanted === settled) return;
    const timer = setTimeout(() => setSettled(wanted), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [settled, wanted]);
  const searchable = wanted.replace(/\s/g, "").length >= LEAST_CHARACTERS;
  const query = useRpcQuery({
    contract: threadGraphRpcContract,
    method: "related",
    input: { text: settled },
    enabled: searchable && settled === wanted,
  });
  if (!searchable) return { status: "idle", threads: NONE };
  if (settled !== wanted || query.isLoading) {
    return { status: "loading", threads: NONE };
  }
  if (query.data === undefined) return { status: "failed", threads: NONE };
  return {
    status: "idle",
    threads: query.data.status === "found" ? query.data.threads : NONE,
  };
}
