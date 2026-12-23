import { cliCommand, defineCli, PluginCliError } from "@get-bb/plugin-sdk";
import {
  buildBranches,
  filterBranches,
  findBranch,
  isRunning,
  openCount,
  plural,
  RELATION,
  type GraphLink,
  type GraphThread,
} from "./graph.js";
import type { GraphSnapshot } from "./rpc.js";

const JSON_OPTION = {
  type: "boolean",
  description: "Emit machine-readable JSON",
} as const;

function more(total: number, shown: number): string[] {
  return total > shown ? [`... ${total - shown} more`] : [];
}

function resolveProject(
  projects: GraphSnapshot["projects"],
  value: string | undefined,
): string | null {
  if (value === undefined) return null;
  const project =
    projects.find((entry) => entry.id === value) ??
    projects.find((entry) => entry.name.toLowerCase() === value.toLowerCase());
  if (project === undefined) {
    throw new PluginCliError(`No project ${value}`, {
      code: "project_not_found",
      hint: "Run `bb project list` for the ids and names.",
    });
  }
  return project.id;
}

function minute(timestamp: number): string {
  return `${new Date(timestamp).toISOString().slice(0, 16)}Z`;
}

function lastActive(thread: GraphThread): string {
  return `last active ${isRunning(thread) ? "now" : minute(thread.lastActiveAt)}`;
}

function threadLine(thread: GraphThread, links: readonly GraphLink[]): string {
  const state = thread.archived ? "archived" : thread.status;
  const relations = links
    .filter((link) => link.to === thread.id)
    .map((link) => `${RELATION[link.kind]} ${link.from}`);
  const suffix = relations.length === 0 ? "" : `  (${relations.join(", ")})`;
  return `${thread.id}  created ${minute(thread.createdAt)}  ${lastActive(thread)}  ${state}  ${thread.title}${suffix}`;
}

export function createThreadGraphCli(load: () => Promise<GraphSnapshot>) {
  return defineCli({
    name: "thread-graph",
    summary: "List conversations grouped into branches of linked threads",
    description:
      "Threads belong to the same branch when one is a child, handoff or fork of the other, or a prompt in one mentions the other.",
    commands: {
      list: cliCommand({
        summary: "List branches, the most recently active first",
        options: {
          text: {
            type: "string",
            description: "Only branches with this text in a thread title",
          },
          project: {
            type: "string",
            description:
              "Only branches with a thread in this project id or name",
          },
          open: {
            type: "boolean",
            description: "Only branches with a thread that is not archived",
          },
          limit: {
            type: "integer",
            min: 1,
            max: 1000,
            default: 20,
            description: "Branches to print",
          },
          json: JSON_OPTION,
        },
        async run({ options }) {
          const snapshot = await load();
          const branches = filterBranches(
            buildBranches(snapshot.threads, snapshot.links),
            {
              text: options.text ?? "",
              projectId: resolveProject(snapshot.projects, options.project),
              openOnly: options.open,
              includeUnlinked: false,
            },
          );
          const shown = branches.slice(0, options.limit);
          if (options.json) {
            return {
              exitCode: 0,
              stdout: JSON.stringify({
                total: branches.length,
                branches: shown.map((branch) => ({
                  id: branch.id,
                  title: branch.title,
                  threadCount: branch.threads.length,
                  openCount: openCount(branch),
                  newestThread: branch.threads[0],
                  freshestThread: branch.freshest,
                })),
              }),
            };
          }
          if (shown.length === 0) {
            return { exitCode: 0, stdout: "No linked threads found." };
          }
          return {
            exitCode: 0,
            stdout: [
              ...shown.map(
                (branch) =>
                  `${branch.id}  ${plural(branch.threads.length, "thread")}, ${openCount(branch)} open  ${lastActive(branch.freshest)}  ${branch.title}`,
              ),
              ...more(branches.length, shown.length),
            ].join("\n"),
          };
        },
      }),
      show: cliCommand({
        summary: "Show the branch a thread belongs to, newest thread first",
        positionals: [
          {
            name: "thread-id",
            description: "Any thread in the branch",
            required: true,
          },
        ],
        options: {
          limit: {
            type: "integer",
            min: 1,
            max: 1000,
            default: 50,
            description: "Threads to print",
          },
          json: JSON_OPTION,
        },
        async run({ positionals, options }) {
          const snapshot = await load();
          const threadId = positionals["thread-id"];
          const branch = findBranch(
            buildBranches(snapshot.threads, snapshot.links),
            threadId,
          );
          if (branch === null) {
            throw new PluginCliError(`No thread ${threadId} in the graph`, {
              code: "thread_not_found",
              hint: "Hidden and deleted threads are left out of the graph.",
            });
          }
          const shown = branch.threads.slice(0, options.limit);
          const shownIds = new Set(shown.map((thread) => thread.id));
          const links = branch.links.filter(
            (link) => shownIds.has(link.from) || shownIds.has(link.to),
          );
          if (options.json) {
            return {
              exitCode: 0,
              stdout: JSON.stringify({
                id: branch.id,
                title: branch.title,
                total: branch.threads.length,
                threads: shown,
                links,
              }),
            };
          }
          return {
            exitCode: 0,
            stdout: [
              `${branch.title}: ${plural(branch.threads.length, "thread")}, ${openCount(branch)} open`,
              ...shown.map((thread) => threadLine(thread, links)),
              ...more(branch.threads.length, shown.length),
            ].join("\n"),
          };
        },
      }),
    },
  });
}
