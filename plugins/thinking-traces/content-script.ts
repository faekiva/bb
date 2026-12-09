import { getOpenMode, subscribeOpenMode } from "./mode.js";

const ROW_ATTRIBUTE = "data-timeline-row-id";
const TOGGLE_SELECTOR = "button[aria-expanded], [role='button'][aria-expanded]";
const THINKING_ROW_ID = /(?:^|:)op:reasoning(?::|$)/u;
const MAX_FORCED_CLICKS = 3;

export function isThinkingRowId(rowId: string): boolean {
  return THINKING_ROW_ID.test(rowId);
}

function isOpen(toggle: Element): boolean {
  return toggle.getAttribute("aria-expanded") === "true";
}

function ownToggle(row: HTMLElement): HTMLElement | null {
  for (const toggle of row.querySelectorAll<HTMLElement>(TOGGLE_SELECTOR)) {
    if (toggle.closest(`[${ROW_ATTRIBUTE}]`) === row) return toggle;
  }
  return null;
}

function nextFrame(callback: () => void): () => void {
  if (typeof requestAnimationFrame === "function") {
    const handle = requestAnimationFrame(() => callback());
    return () => cancelAnimationFrame(handle);
  }
  const handle = setTimeout(callback, 0);
  return () => clearTimeout(handle);
}

export interface ThinkingTraceSyncOptions {
  schedule?(callback: () => void): () => void;
  root?: HTMLElement;
  observe?: (callback: () => void, root: HTMLElement) => () => void;
}

function observeRows(callback: () => void, root: HTMLElement): () => void {
  const observer = new MutationObserver(callback);
  observer.observe(root, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["aria-expanded"],
  });
  return () => observer.disconnect();
}

export function mountThinkingTraceSync(
  options: ThinkingTraceSyncOptions = {},
): () => void {
  const schedule = options.schedule ?? nextFrame;
  const root = options.root ?? document.body;
  const observe = options.observe ?? observeRows;
  const touchedByUser = new Set<string>();
  const forcedClicks = new Map<string, number>();
  let cancelPending: (() => void) | null = null;
  let pending = false;
  let stopped = false;
  let applyingSelfClick = false;

  const sync = (): void => {
    if (stopped) return;
    const open = getOpenMode();
    for (const row of root.querySelectorAll<HTMLElement>(
      `[${ROW_ATTRIBUTE}]`,
    )) {
      const rowId = row.getAttribute(ROW_ATTRIBUTE) ?? "";
      if (!isThinkingRowId(rowId) || touchedByUser.has(rowId)) continue;
      const toggle = ownToggle(row);
      if (toggle === null || isOpen(toggle) === open) continue;
      const clicks = forcedClicks.get(rowId) ?? 0;
      if (clicks >= MAX_FORCED_CLICKS) continue;
      forcedClicks.set(rowId, clicks + 1);
      applyingSelfClick = true;
      try {
        toggle.click();
      } finally {
        applyingSelfClick = false;
      }
    }
  };

  const requestSync = (): void => {
    if (stopped || pending) return;
    pending = true;
    const cancel = schedule(() => {
      pending = false;
      cancelPending = null;
      sync();
    });
    if (pending) cancelPending = cancel;
  };

  const onClickCapture = (event: Event): void => {
    if (applyingSelfClick) return;
    const target = event.target instanceof Element ? event.target : null;
    const toggle = target?.closest(TOGGLE_SELECTOR);
    const row = toggle?.closest(`[${ROW_ATTRIBUTE}]`);
    if (!toggle || !(row instanceof HTMLElement)) return;
    if (ownToggle(row) !== toggle) return;
    const rowId = row.getAttribute(ROW_ATTRIBUTE) ?? "";
    if (isThinkingRowId(rowId)) touchedByUser.add(rowId);
  };

  document.addEventListener("click", onClickCapture, true);
  const unsubscribeMode = subscribeOpenMode(() => {
    touchedByUser.clear();
    forcedClicks.clear();
    requestSync();
  });
  const disconnect = observe(requestSync, root);
  requestSync();

  return () => {
    stopped = true;
    document.removeEventListener("click", onClickCapture, true);
    unsubscribeMode();
    disconnect();
    cancelPending?.();
    cancelPending = null;
    pending = false;
    touchedByUser.clear();
    forcedClicks.clear();
  };
}
