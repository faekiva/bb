import {
  experimental_useRpcQuery as useRpcQuery,
  useRealtime,
  type ExperimentalBadge,
} from "@get-bb/plugin-sdk/app";
import { useCallback } from "react";
import { INBOX_CHANNEL } from "../channels.js";
import { inboxRpcContract } from "../rpc.js";
import { inboxItems, waitingItems } from "./inbox-data.js";
import type {
  FindDestinationEntry,
  InboxEvent,
  InboxItem,
  InboxThread,
  PendingAnswer,
  SweepStateResult,
} from "./types.js";

const CHANGELOG_LIMIT = 200;
const NO_ITEMS: readonly InboxItem[] = [];
const NO_THREADS: readonly InboxThread[] = [];
const NO_EVENTS: readonly InboxEvent[] = [];
const NO_PENDING: readonly PendingAnswer[] = [];
const NO_DESTINATIONS: readonly FindDestinationEntry[] = [];
const NO_HELD: SweepStateResult["held"] = [];
const NO_RESURFACING: SweepStateResult["resurfacing"] = [];

export interface InboxSnapshot {
  status: "loading" | "error" | "ready";
  items: readonly InboxItem[];
  threads: readonly InboxThread[];
  events: readonly InboxEvent[];
  pending: readonly PendingAnswer[];
  destinations: readonly FindDestinationEntry[];
  held: SweepStateResult["held"];
  resurfacing: SweepStateResult["resurfacing"];
  error: string | null;
  refetch: () => void;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function useInboxSnapshot(): InboxSnapshot {
  const itemsQuery = useRpcQuery({
    contract: inboxRpcContract,
    method: "items_list",
    input: { status: "open" },
  });
  const threadsQuery = useRpcQuery({
    contract: inboxRpcContract,
    method: "threads_list",
    input: {},
  });
  const eventsQuery = useRpcQuery({
    contract: inboxRpcContract,
    method: "changelog_list",
    input: { limit: CHANGELOG_LIMIT },
  });
  const pendingQuery = useRpcQuery({
    contract: inboxRpcContract,
    method: "answers_pending",
    input: {},
  });
  const destinationsQuery = useRpcQuery({
    contract: inboxRpcContract,
    method: "find_destinations",
    input: {},
  });
  const sweepQuery = useRpcQuery({
    contract: inboxRpcContract,
    method: "sweep_state",
    input: {},
  });

  const { refetch: refetchItems } = itemsQuery;
  const { refetch: refetchThreads } = threadsQuery;
  const { refetch: refetchEvents } = eventsQuery;
  const { refetch: refetchPending } = pendingQuery;
  const { refetch: refetchDestinations } = destinationsQuery;
  const { refetch: refetchSweep } = sweepQuery;
  const refetch = useCallback(() => {
    void refetchItems();
    void refetchThreads();
    void refetchEvents();
    void refetchPending();
    void refetchDestinations();
    void refetchSweep();
  }, [
    refetchDestinations,
    refetchEvents,
    refetchItems,
    refetchPending,
    refetchSweep,
    refetchThreads,
  ]);

  useRealtime(INBOX_CHANNEL, () => {
    refetch();
  });

  const error =
    itemsQuery.error ??
    threadsQuery.error ??
    eventsQuery.error ??
    pendingQuery.error;
  const ready =
    itemsQuery.data !== undefined &&
    threadsQuery.data !== undefined &&
    eventsQuery.data !== undefined &&
    pendingQuery.data !== undefined;
  const status =
    error !== null ? "error" : ready ? "ready" : ("loading" as const);

  return {
    status,
    items: itemsQuery.data?.items ?? NO_ITEMS,
    threads: threadsQuery.data?.threads ?? NO_THREADS,
    events: eventsQuery.data?.events ?? NO_EVENTS,
    pending: pendingQuery.data?.answers ?? NO_PENDING,
    destinations: destinationsQuery.data?.destinations ?? NO_DESTINATIONS,
    held: sweepQuery.data?.held ?? NO_HELD,
    resurfacing: sweepQuery.data?.resurfacing ?? NO_RESURFACING,
    error: error === null ? null : messageOf(error),
    refetch,
  };
}

export function useInboxBadge(): ExperimentalBadge | null {
  const itemsQuery = useRpcQuery({
    contract: inboxRpcContract,
    method: "items_list",
    input: { status: "open" },
  });
  const threadsQuery = useRpcQuery({
    contract: inboxRpcContract,
    method: "threads_list",
    input: {},
  });
  const { refetch } = itemsQuery;

  useRealtime(INBOX_CHANNEL, () => {
    void refetch();
  });

  const items = itemsQuery.data?.items;
  const threads = threadsQuery.data?.threads;
  if (items === undefined || threads === undefined) return null;

  const open = waitingItems(inboxItems(items, threads));
  if (open.length === 0) return null;

  const blocking = open.filter((item) => item.blocking).length;
  return {
    count: open.length,
    tone: blocking > 0 ? "warning" : "neutral",
    label: `${String(open.length)} open ${open.length === 1 ? "item" : "items"}`,
  };
}
