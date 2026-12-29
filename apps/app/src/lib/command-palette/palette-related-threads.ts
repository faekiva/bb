import type { ThreadSearchResponse } from "@bb/server-contract";
import type { ThreadArchiveFilter } from "@/lib/thread-lifecycle-filter";
import type {
  PaletteThreadSort,
  PaletteThreadSortDirection,
} from "./palette-preferences";
import {
  serverRow,
  sortRows,
  type PaletteThreadSearchRow,
} from "./palette-thread-search";

export function relatedThreadRows({
  lifecycles,
  now,
  projectNamesById,
  response,
  shownRows,
  sort,
  sortDirection,
}: {
  lifecycles: readonly ThreadArchiveFilter[];
  now: number;
  projectNamesById: ReadonlyMap<string, string>;
  response: ThreadSearchResponse | undefined;
  shownRows: readonly PaletteThreadSearchRow[];
  sort: PaletteThreadSort;
  sortDirection: PaletteThreadSortDirection;
}): PaletteThreadSearchRow[] {
  if (response === undefined) return [];
  const shownIds = new Set(shownRows.map((row) => row.threadId));
  const rows = lifecycles
    .flatMap((lifecycle) =>
      response[lifecycle].results.map((result) => ({ lifecycle, result })),
    )
    .filter(({ result }) => !shownIds.has(result.thread.id))
    .sort(
      (left, right) =>
        (right.result.similarity ?? 0) - (left.result.similarity ?? 0),
    )
    .map(({ lifecycle, result }) => ({
      ...serverRow(
        result.thread,
        result.matches,
        lifecycle,
        projectNamesById,
        now,
        sort,
      ),
      id: `related:${result.thread.id}`,
      excerpt: result.excerpt
        ? { text: result.excerpt, highlightRanges: [] }
        : null,
    }));
  return sortRows(rows, sort, sortDirection);
}
