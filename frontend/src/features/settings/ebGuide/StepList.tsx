import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check } from "lucide-react";
import { Button } from "@/shared/ui/Button";

const DOT =
  "flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold tabular-nums";

/**
 * A guide's steps, one 40px row each, any of them a click away. On a phone it folds into one
 * line ("Step 4 of 9 · Show all steps") that opens it. Shared by the setup guides: `copy` is
 * the guide's i18n prefix, which holds `stepList`, `stepOf`, `showAll`, `hideAll`, each
 * step's `steps.<id>.title` and, for a guide that ticks steps, `stateDone`.
 */
export function StepList<Id extends string>({
  steps,
  current,
  done,
  collapsible,
  onGo,
  copy,
}: {
  steps: readonly { id: Id }[];
  current: Id | null;
  /** Steps known to be done, ticked; a guide that can't tell passes nothing. */
  done?: Partial<Record<Id, boolean>>;
  collapsible: boolean;
  onGo: (id: Id) => void;
  copy: string;
}) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const fold = useRef<HTMLButtonElement>(null);
  const n = current ? steps.findIndex((s) => s.id === current) + 1 : null;
  const showList = !collapsible || expanded;

  return (
    <div className="flex flex-col gap-2">
      {collapsible && (
        <Button
          ref={fold}
          variant="secondary"
          size="sm"
          className="self-start"
          aria-expanded={expanded}
          onClick={() => setExpanded((e) => !e)}
        >
          {n ? `${t(`${copy}.stepOf`, { n, total: steps.length })} · ` : ""}
          {t(expanded ? `${copy}.hideAll` : `${copy}.showAll`)}
        </Button>
      )}
      {showList && (
        <ol aria-label={t(`${copy}.stepList`)} className="flex flex-col">
          {steps.map((s, i) => {
            const isCurrent = s.id === current;
            const isDone = !!done?.[s.id];
            const state = isDone ? "done" : isCurrent ? "current" : "todo";
            return (
              <li key={s.id}>
                <button
                  type="button"
                  aria-current={isCurrent ? "step" : undefined}
                  onClick={() => {
                    onGo(s.id);
                    if (!collapsible) return;
                    setExpanded(false);
                    // The row goes with the list: focus stays on the fold, which reads the
                    // new step, rather than dropping to the page.
                    fold.current?.focus();
                  }}
                  className={`relative flex h-10 w-full items-center gap-3 rounded-md pl-3 pr-2 text-left text-sm hover:bg-surface-subtle ${isCurrent ? "font-semibold text-text" : "text-text"}`}
                >
                  {/* The current row: an inset bar as well as the filled disc, never colour alone. */}
                  {isCurrent && (
                    <span
                      aria-hidden="true"
                      className="absolute inset-y-1.5 left-0 w-1 rounded-full bg-primary"
                    />
                  )}
                  <span
                    aria-hidden="true"
                    className={`${DOT} ${
                      state === "done"
                        ? "bg-success/15 text-success ring-1 ring-inset ring-success/40"
                        : state === "current"
                          ? "bg-primary text-on-primary"
                          : "bg-surface text-text-muted ring-1 ring-inset ring-border-strong"
                    }`}
                  >
                    {state === "done" ? (
                      <Check className="h-3.5 w-3.5" />
                    ) : (
                      i + 1
                    )}
                  </span>
                  <span className="min-w-0 flex-1 truncate">
                    <span className="sr-only">{i + 1}. </span>
                    {t(`${copy}.steps.${s.id}.title`)}
                    {isDone && (
                      <span className="sr-only">
                        {" "}
                        ({t(`${copy}.stateDone`)})
                      </span>
                    )}
                  </span>
                </button>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}
