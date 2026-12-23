import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { LINK_KINDS } from "./graph.js";

export const GRAPH_CHANNEL = "graph-changed";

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
  links: z.array(
    z.object({
      from: z.string(),
      to: z.string(),
      kind: z.enum(LINK_KINDS),
    }),
  ),
  projects: z.array(z.object({ id: z.string(), name: z.string() })),
});

export type GraphSnapshot = z.infer<typeof graphSnapshotSchema>;

export const threadGraphRpcContract = defineRpcContract({
  graph: { input: z.object({}).strict(), output: graphSnapshotSchema },
  branch: {
    input: z.object({ threadId: z.string() }).strict(),
    output: graphSnapshotSchema,
  },
});
