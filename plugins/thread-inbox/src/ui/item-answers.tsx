import { Icon } from "@/components/ui/icon";
import { useCallback, useState } from "react";
import {
  type Explanation,
  explanationFor,
  flippedRoute,
  recommendedRoute,
  resolveRoutes,
  routeLabel,
  type RouteOverrides,
} from "./answers.js";
import type { AnswerActions } from "./use-answers.js";
import type { AnswerRoute, InboxItem } from "./types.js";

export interface ItemAnswersProps {
  item: InboxItem;
  actions: AnswerActions;
}

export function ItemAnswers({ item, actions }: ItemAnswersProps) {
  const [overrides, setOverrides] = useState<RouteOverrides>({});
  const [ownRoute, setOwnRoute] = useState<AnswerRoute | null>(null);
  const [ownText, setOwnText] = useState("");
  const [explained, setExplained] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const routes = resolveRoutes(item, overrides);
  const freeRoute = ownRoute ?? recommendedRoute(routes);
  const pending = actions.pendingFor(item.id);
  const explanation = explanationFor(item, routes);

  const flip = useCallback((index: number, current: AnswerRoute) => {
    setOverrides((previous) => ({
      ...previous,
      [index]: flippedRoute(current),
    }));
  }, []);

  const send = useCallback(
    (text: string, route: AnswerRoute) => {
      const trimmed = text.trim();
      if (trimmed === "") return;
      setBusy(true);
      setNotice(null);
      void actions.press({ itemId: item.id, text: trimmed, route }).then(
        () => {
          setBusy(false);
          setOwnText("");
        },
        (error: unknown) => {
          setBusy(false);
          setNotice(messageOf(error));
        },
      );
    },
    [actions, item.id],
  );

  const undo = useCallback(() => {
    setBusy(true);
    setNotice(null);
    void actions.undo(item.id).then(
      (undone) => {
        setBusy(false);
        setNotice(
          undone
            ? "Nothing was sent."
            : "It was already sent — too late to undo.",
        );
      },
      (error: unknown) => {
        setBusy(false);
        setNotice(messageOf(error));
      },
    );
  }, [actions, item.id]);

  return (
    <div className="mt-2 flex flex-col gap-2" data-item-answers={item.id}>
      {pending === undefined ? (
        <>
          {item.answers.length === 0 ? null : (
            <ul className="flex flex-wrap gap-1.5">
              {item.answers.map((answer, index) => {
                const route = routes[index] ?? answer.route;
                return (
                  <li
                    key={`${answer.label}:${String(index)}`}
                    data-answer-route={route}
                    className="flex items-stretch overflow-hidden rounded-md border border-border-hairline"
                  >
                    <button
                      type="button"
                      data-answer-press={answer.label}
                      aria-label={`Press ${answer.label}`}
                      title={answer.text}
                      disabled={busy}
                      onClick={() => {
                        send(answer.text, route);
                      }}
                      className="flex flex-col items-start px-2 py-1 text-left text-xs text-foreground transition-colors hover:bg-state-hover focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-60"
                    >
                      <span>{answer.label}</span>
                      <span className="text-2xs text-muted-foreground">
                        {routeLabel(route)}
                      </span>
                    </button>
                    <button
                      type="button"
                      aria-label={`Flip the route for ${answer.label}`}
                      title="Send it the other way"
                      disabled={busy}
                      onClick={() => {
                        flip(index, route);
                      }}
                      className="flex items-center border-l border-border-hairline px-1.5 text-subtle-foreground transition-colors hover:bg-state-hover hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-60"
                    >
                      <Icon
                        name="ArrowUpDown"
                        aria-hidden="true"
                        className="size-3"
                      />
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
          <div className="flex flex-wrap items-end gap-1.5">
            <textarea
              aria-label="Answer in your own words"
              rows={2}
              value={ownText}
              placeholder="Answer in your own words…"
              onChange={(event) => {
                setOwnText(event.target.value);
              }}
              className="min-h-8 min-w-40 flex-1 resize-y rounded-md border border-border-hairline bg-surface px-2 py-1 text-xs text-foreground placeholder:text-subtle-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
            />
            <div className="flex items-stretch overflow-hidden rounded-md border border-border-hairline">
              <button
                type="button"
                data-free-text-send
                disabled={busy || ownText.trim() === ""}
                onClick={() => {
                  send(ownText, freeRoute);
                }}
                className="px-2 py-1 text-xs text-foreground transition-colors hover:bg-state-hover focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-60"
              >
                Send
                <span className="ml-1.5 text-2xs text-muted-foreground">
                  {routeLabel(freeRoute)}
                </span>
              </button>
              <button
                type="button"
                aria-label="Flip the route for your own answer"
                title="Send it the other way"
                disabled={busy}
                onClick={() => {
                  setOwnRoute(flippedRoute(freeRoute));
                }}
                className="flex items-center border-l border-border-hairline px-1.5 text-subtle-foreground transition-colors hover:bg-state-hover hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-60"
              >
                <Icon
                  name="ArrowUpDown"
                  aria-hidden="true"
                  className="size-3"
                />
              </button>
            </div>
          </div>
        </>
      ) : (
        <div
          data-answer-pending={item.id}
          className="flex flex-wrap items-center gap-2 text-2xs text-muted-foreground"
        >
          <span>{routeLabel(pending.route)} in three seconds…</span>
          <button
            type="button"
            data-answer-undo
            disabled={busy}
            onClick={undo}
            className="rounded-sm text-foreground underline underline-offset-2 hover:text-attention-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-60"
          >
            Undo
          </button>
        </div>
      )}

      <button
        type="button"
        data-explain-toggle
        onClick={() => {
          setExplained((previous) => !previous);
        }}
        className="w-fit rounded-sm text-2xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
      >
        {explained ? "Hide explanation" : "Explain"}
      </button>
      {explained ? <ExplainPanel explanation={explanation} /> : null}

      {notice === null ? null : (
        <p role="status" className="text-2xs text-muted-foreground">
          {notice}
        </p>
      )}
    </div>
  );
}

function ExplainPanel({ explanation }: { explanation: Explanation }) {
  return (
    <dl
      data-explain
      className="space-y-1 rounded-md bg-surface-raised px-2 py-1.5 text-2xs leading-4 text-muted-foreground"
    >
      {explanation.detail === null ? null : (
        <div>
          <dt className="inline text-subtle-foreground">What it means: </dt>
          <dd className="inline">{explanation.detail}</dd>
        </div>
      )}
      {explanation.premise === null ? null : (
        <div>
          <dt className="inline text-subtle-foreground">It rests on: </dt>
          <dd className="inline">{explanation.premise}</dd>
        </div>
      )}
      <div>
        <dt className="text-subtle-foreground">What each answer sends:</dt>
        <dd>
          {explanation.answers.length === 0 ? (
            <p data-explain-no-answers>
              Its reply suggested no answer, so say it in your own words.
            </p>
          ) : (
            <ul className="space-y-0.5">
              {explanation.answers.map((answer, index) => (
                <li
                  key={`${answer.label}:${String(index)}`}
                  data-explain-answer-route={answer.route}
                >
                  <span className="text-foreground">{answer.label}</span>
                  <span>{" — "}</span>
                  <span>{answer.text}</span>
                  <span> </span>
                  <span className="text-subtle-foreground">
                    ({routeLabel(answer.route).toLowerCase()})
                  </span>
                </li>
              ))}
            </ul>
          )}
        </dd>
      </div>
    </dl>
  );
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
