import { forwardRef, useEffect, useId, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Pointer, X } from "lucide-react";
import { Button } from "../Button";
import { IconButton } from "../IconButton";
import type { Placement } from "./placement";

type Props = {
  /** "opening": the card that offers a tour (Not now, Start, Stop showing tours). */
  mode: "opening" | "step";
  /** The card's accessible name ("Expenses tour"), the same on every step so it isn't
   *  announced again each time. */
  tourName: string;
  title: string;
  body: string;
  /** Opening card: the page's `IconTile`, or the welcome's mark, before the title. */
  icon?: ReactNode;
  /** Opening card: "5 steps". */
  stepsLabel?: string;
  /** Step card: "2 of 9". */
  count?: { current: number; total: number };
  /** Click step: the instruction line ("Open Overview"). */
  action?: string;
  /** Absent on the first step. */
  onBack?: () => void;
  /** Next, Done, or the opening card's Start. */
  onNext: () => void;
  nextLabel: "next" | "done";
  /** Secondary on a click step, so the highlighted control is the one primary thing. */
  nextVariant: "primary" | "secondary";
  /** ×, Esc (the engine's), and the opening card's Not now. */
  onEnd: () => void;
  /** Opening card only: Stop showing tours. */
  onStopAll?: () => void;
  /** After Next in the footer (the welcome's Go to Accounts). */
  extra?: ReactNode;
  placement: Placement;
};

// Written out whole: Tailwind only generates classes it finds as literal text.
const WIDTH = {
  step: "w-[min(22rem,calc(100vw-32px))]",
  opening: "w-[min(25rem,calc(100vw-32px))]",
};
const DOCKED = {
  bottom: "inset-x-4 bottom-[max(16px,env(safe-area-inset-bottom))]",
  top: "inset-x-4 top-4",
};

/**
 * A tour's card, floating over its overlay (`TourOverlay`) with the dialog's surface. Not
 * modal (`aria-modal="false"`): on a click step the highlighted control outside it stays
 * usable. A step is announced through a polite live region inside it rather than by
 * describing the dialog, so nothing is read twice; an opening card is described by its body.
 *
 * It moves no focus itself: the engine focuses the button marked `data-tour-focus` (Start,
 * or Next on a look-only step) or, on a click step, the highlighted control. The ref is the
 * dialog element, for the engine's Tab trap.
 */
export const TourCard = forwardRef<HTMLDivElement, Props>(function TourCard(
  {
    mode,
    tourName,
    title,
    body,
    icon,
    stepsLabel,
    count,
    action,
    onBack,
    onNext,
    nextLabel,
    nextVariant,
    onEnd,
    onStopAll,
    extra,
    placement,
  },
  ref,
) {
  const { t } = useTranslation();
  const bodyId = useId();
  const metaId = useId();
  const opening = mode === "opening";

  const announcement =
    !opening && count
      ? [
          t("tours.common.announce", {
            current: count.current,
            total: count.total,
            title,
            body,
          }),
          action,
        ]
          .filter(Boolean)
          .join(" ")
      : "";
  // Written after the region is in the page: a live region that arrives with its text (a
  // card mounted afresh) is often not read out.
  const [said, setSaid] = useState("");
  useEffect(() => setSaid(announcement), [announcement]);

  const position = placement.docked ? DOCKED[placement.docked] : WIDTH[mode];

  return (
    <div
      ref={ref}
      role="dialog"
      aria-modal="false"
      aria-label={tourName}
      aria-describedby={
        opening
          ? [bodyId, stepsLabel ? metaId : null].filter(Boolean).join(" ")
          : undefined
      }
      style={
        placement.docked
          ? undefined
          : { top: placement.top, left: placement.left }
      }
      className={`fixed z-[71] max-h-[calc(100dvh-32px)] overflow-y-auto rounded-xl border border-border bg-surface p-5 text-text shadow-lg animate-fade-in motion-reduce:animate-none ${position}`}
    >
      {opening ? (
        <>
          <div className="flex items-center gap-2">
            {icon}
            <h2 className="min-w-0 break-words text-lg font-semibold">
              {title}
            </h2>
          </div>
          <p id={bodyId} className="mt-2 text-sm text-text">
            {body}
          </p>
          {stepsLabel && (
            <p id={metaId} className="mt-1 text-xs text-text-muted">
              {stepsLabel}
            </p>
          )}
          <div className="mt-4 flex justify-end gap-2">
            <Button variant="secondary" size="sm" onClick={onEnd}>
              {t("tours.common.notNow")}
            </Button>
            <Button size="sm" onClick={onNext} data-tour-focus="">
              {t("tours.common.start")}
            </Button>
          </div>
          {onStopAll && (
            <div className="mt-4 border-t border-border pt-3">
              <Button variant="secondary" size="sm" onClick={onStopAll}>
                {t("tours.common.stopAll")}
              </Button>
            </div>
          )}
        </>
      ) : (
        <>
          <div className="flex items-center justify-between gap-2">
            {count && (
              <span className="text-xs font-medium tabular-nums text-text-muted">
                {t("tours.common.count", {
                  current: count.current,
                  total: count.total,
                })}
              </span>
            )}
            <IconButton
              label={t("tours.common.end")}
              onClick={onEnd}
              size="sm"
              className="-mr-2 ml-auto"
              icon={<X aria-hidden="true" className="h-4 w-4" />}
            />
          </div>
          <h2 className="mt-1 break-words text-base font-semibold">{title}</h2>
          <p className="mt-1 text-sm text-text">{body}</p>
          {action && (
            <p className="mt-3 flex items-center gap-2 text-sm font-medium text-text">
              <Pointer
                aria-hidden="true"
                className="h-4 w-4 shrink-0 text-primary"
              />
              {action}
            </p>
          )}
          <div className="mt-4 flex items-center gap-2">
            {onBack && (
              <Button variant="secondary" size="sm" onClick={onBack}>
                {t("tours.common.back")}
              </Button>
            )}
            <Button
              variant={nextVariant}
              size="sm"
              onClick={onNext}
              className="ml-auto"
              data-tour-focus={action ? undefined : ""}
            >
              {nextLabel === "done"
                ? t("tours.common.done")
                : t("tours.common.next")}
            </Button>
            {extra}
          </div>
        </>
      )}
      <p aria-live="polite" className="sr-only">
        {said}
      </p>
    </div>
  );
});
