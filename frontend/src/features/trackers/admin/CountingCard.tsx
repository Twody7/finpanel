import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Alert } from "@/shared/ui/Alert";
import { CARD, CARD_PADDING, SectionHeader } from "@/shared/ui/Card";
import { Select } from "@/shared/ui/Select";
import { Switch } from "@/shared/ui/Switch";
import { errorMessage } from "@/shared/api/errorMessage";
import type { Category } from "@/features/categories/useCategories";
import { useTrackerMutations, type Tracker } from "../api";
import {
  categoryKindOfSide,
  countedField,
  kindOf,
  sidesOf,
  type Side,
} from "./kinds";

/** Per side the kind has, whether its entries count in household Expenses, and under which
 *  household category. Each change saves on its own; the switch is the feedback. */
export function CountingCard({
  tracker,
  categories,
}: {
  tracker: Tracker;
  /** Every category, household and trackers', archived ones included. */
  categories: Category[];
}) {
  const { t } = useTranslation();
  const titleId = useId();
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  return (
    <section
      aria-labelledby={titleId}
      className={`${CARD} ${CARD_PADDING} flex flex-1 flex-col gap-4`}
    >
      <SectionHeader
        titleId={titleId}
        title={t("trackers.counting.title")}
        description={t("trackers.counting.description")}
      />
      {sidesOf(kindOf(tracker)).map((side, i) => (
        <SideBlock
          key={`${tracker.id}-${side}`}
          tracker={tracker}
          side={side}
          categories={categories}
          divided={i > 0}
          onSaving={() => {
            setError(null);
            setSaved(false);
          }}
          onSaved={() => setSaved(true)}
          onError={(e) => setError(errorMessage(e, t))}
        />
      ))}
      {error && (
        <Alert tone="danger" role="alert">
          {error}
        </Alert>
      )}
      <p className="mt-auto text-xs text-text-muted">
        {t("trackers.counting.hint")}
      </p>
      <p aria-live="polite" className="sr-only">
        {saved ? t("trackers.counting.saved") : ""}
      </p>
    </section>
  );
}

function SideBlock({
  tracker,
  side,
  categories,
  divided,
  onSaving,
  onSaved,
  onError,
}: {
  tracker: Tracker;
  side: Side;
  categories: Category[];
  divided: boolean;
  onSaving: () => void;
  onSaved: () => void;
  onError: (e: unknown) => void;
}) {
  const { t } = useTranslation();
  const { update } = useTrackerMutations();
  const field = countedField(side);
  const stored = tracker[field];
  // On with nothing chosen yet: nothing is saved until a category is.
  const [pending, setPending] = useState(false);
  const [missing, setMissing] = useState(false);
  const selectRef = useRef<HTMLSelectElement>(null);
  // What the select shows: the choice being saved, until the stored one comes back.
  const [choice, setChoice] = useState(stored ?? "");
  useEffect(() => setChoice(stored ?? ""), [stored]);
  const on = stored !== null || pending;
  useEffect(() => {
    if (pending) selectRef.current?.focus();
  }, [pending]);

  const save = (value: string | null) => {
    onSaving();
    update.mutate(
      { id: tracker.id, patch: { [field]: value } },
      {
        onSuccess: () => {
          setPending(false);
          onSaved();
        },
        // The switch goes back to what is stored.
        onError: (e) => {
          setPending(false);
          setChoice(stored ?? "");
          onError(e);
        },
      },
    );
  };

  const kind = categoryKindOfSide(side);
  const options = categories
    .filter(
      (c) =>
        c.tracker_id === null &&
        c.kind === kind &&
        !c.is_utility &&
        (!c.archived_at || c.id === stored),
    )
    .map((c) => ({ value: c.id, label: `${c.emoji} ${c.name}` }));

  return (
    <div
      aria-busy={update.isPending || undefined}
      className={`flex flex-col gap-3 ${divided ? "border-t border-border pt-4" : ""}`}
    >
      <Switch
        label={t(`trackers.counting.${side}`)}
        checked={on}
        held={update.isPending}
        onChange={(next) => {
          setMissing(false);
          if (next) setPending(true);
          else if (stored !== null) save(null);
          else setPending(false);
        }}
      />
      {on && (
        // Under the label, not the track.
        <div className="max-w-xs pl-14">
          <Select
            ref={selectRef}
            label={t("trackers.counting.under")}
            value={choice}
            error={missing ? t("trackers.counting.required") : undefined}
            onChange={(e) => {
              setMissing(false);
              setChoice(e.target.value);
              if (e.target.value) save(e.target.value);
            }}
            onBlur={(e) => setMissing(!e.target.value)}
            options={[
              ...(choice
                ? []
                : [{ value: "", label: t("trackers.counting.choose") }]),
              ...options,
            ]}
          />
        </div>
      )}
    </div>
  );
}
