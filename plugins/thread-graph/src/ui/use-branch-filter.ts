import { useCallback, useState } from "react";
import type { BranchFilter } from "../graph.js";

const DEFAULT_FILTER: BranchFilter = {
  text: "",
  projectId: null,
  openOnly: false,
  includeUnlinked: false,
};

let remembered = DEFAULT_FILTER;

export function resetBranchFilter(): void {
  remembered = DEFAULT_FILTER;
}

export function useBranchFilter(): [
  BranchFilter,
  (change: Partial<BranchFilter>) => void,
] {
  const [filter, setFilter] = useState(remembered);
  const update = useCallback((change: Partial<BranchFilter>) => {
    remembered = { ...remembered, ...change };
    setFilter(remembered);
  }, []);
  return [filter, update];
}
