import type { AnswerRoute, InboxItem } from "./types.js";

export type RouteOverrides = Readonly<Record<number, AnswerRoute>>;

export interface ExplainedAnswer {
  label: string;
  text: string;
  route: AnswerRoute;
}

export interface Explanation {
  detail: string | null;
  premise: string | null;
  answers: readonly ExplainedAnswer[];
}

export function routeLabel(route: AnswerRoute): string {
  return route === "child" ? "Starts a child thread" : "Goes to the thread";
}

export function flippedRoute(route: AnswerRoute): AnswerRoute {
  return route === "child" ? "thread" : "child";
}

export function resolveRoutes(
  item: InboxItem,
  overrides: RouteOverrides,
): AnswerRoute[] {
  return item.answers.map((answer, index) => overrides[index] ?? answer.route);
}

export function recommendedRoute(routes: readonly AnswerRoute[]): AnswerRoute {
  return routes[0] ?? "thread";
}

export function explainsAnything(item: InboxItem): boolean {
  return (
    item.detail !== undefined ||
    item.premise !== undefined ||
    item.answers.length > 0
  );
}

export function explanationFor(
  item: InboxItem,
  routes: readonly AnswerRoute[],
): Explanation | null {
  if (!explainsAnything(item)) return null;
  return {
    detail: item.detail ?? null,
    premise: item.premise ?? null,
    answers: item.answers.map((answer, index) => ({
      label: answer.label,
      text: answer.text,
      route: routes[index] ?? answer.route,
    })),
  };
}
