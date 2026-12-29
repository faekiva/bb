import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { LINK_KINDS } from "./graph.js";

export const GRAPH_CHANNEL = "graph-changed";

export const graphLinkSchema = z.object({
  from: z.string(),
  to: z.string(),
  kind: z.enum(LINK_KINDS),
});

export const graphSnapshotSchema = z.object({
  threads: z.array(
    z.object({
      id: z.string(),
      projectId: z.string(),
      title: z.string(),
      status: z.string(),
      createdAt: z.number(),
      lastActiveAt: z.number(),
      archived: z.boolean(),
      archivedWith: z.array(z.string()),
    }),
  ),
  links: z.array(graphLinkSchema),
  projects: z.array(z.object({ id: z.string(), name: z.string() })),
  mentionsPending: z.boolean(),
});

export const relatedThreadsSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("found"),
    threads: z.array(
      z.object({ threadId: z.string(), similarity: z.number() }),
    ),
  }),
  z.object({ status: z.literal("off") }),
]);

export type RelatedThreads = z.infer<typeof relatedThreadsSchema>;

export type GraphSnapshot = z.infer<typeof graphSnapshotSchema>;

export const threadGraphRpcContract = defineRpcContract({
  graph: { input: z.object({}).strict(), output: graphSnapshotSchema },
  lastGraph: {
    input: z.object({}).strict(),
    output: graphSnapshotSchema.nullable(),
  },
  branch: {
    input: z.object({ threadId: z.string() }).strict(),
    output: graphSnapshotSchema,
  },
  lastBranch: {
    input: z.object({ threadId: z.string() }).strict(),
    output: graphSnapshotSchema.nullable(),
  },
  related: {
    input: z.object({ text: z.string().trim().min(2) }).strict(),
    output: relatedThreadsSchema,
  },
});
