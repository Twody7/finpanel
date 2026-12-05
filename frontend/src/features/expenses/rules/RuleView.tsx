import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { ArrowLeftRight, Ban } from "lucide-react";
import type { Category } from "@/features/categories/useCategories";
import type { Tracker } from "@/features/trackers/api";
import { useLocale } from "@/features/household/useLocale";
import { displayLocale } from "@/shared/format";
import { Badge } from "@/shared/ui/Badge";
import { DetailList } from "@/shared/ui/DetailList";
import { RowViewDialog } from "@/shared/ui/RowViewDialog";
import type { Rule } from "../api";
import { RememberDialog } from "../RememberDialog";
import { ruleAmount, ruleName, ruleTitle } from "./ruleName";
import { formatSchedule } from "./schedule";

/** The tracker a rule's categories belong to: what its outcome names, and what its search
 *  answers to. */
export const ruleTracker = (
  r: Rule,
  categories: Category[],
  trackers: Tracker[],
): Tracker | undefined => {
  const id = categories.find(
    (c) => r.category_ids.includes(c.id) && c.tracker_id,
  )?.tracker_id;
  return id ? trackers.find((tr) => tr.id === id) : undefined;
};

/** "2 months earlier" / "Next month from day 25", or null for a rule with no month shift. */
export function useShiftWords(): (r: Rule) => string | null {
  const { t } = useTranslation();
  return (r) => {
    const earlier = r.month_shift.months_earlier ?? 0;
    const day = r.month_shift.next_month_from_day;
    if (earlier <= 0 && day == null) return null;
    return earlier > 0
      ? t("expenses.rules.shiftEarlier", { count: earlier })
      : t("expenses.rules.shiftNext", { day });
  };
}

const CHIP_ICON = "h-3 w-3 text-text-muted";

/** What a rule does to the entries it matches, as badges: its categories (a tracker's with
 *  the tracker's name in front, an archived one said so), or a transfer, or Exclude. */
export function RuleOutcome({
  rule: r,
  categories,
  trackers,
}: {
  rule: Rule;
  categories: Category[];
  trackers: Tracker[];
}) {
  const { t } = useTranslation();
  if (r.action === "transfer")
    return (
      <Badge icon={<ArrowLeftRight aria-hidden="true" className={CHIP_ICON} />}>
        {t("expenses.outcome.transfer")}
      </Badge>
    );
  if (r.action === "exclude")
    return (
      <Badge icon={<Ban aria-hidden="true" className={CHIP_ICON} />}>
        {t("expenses.rules.exclude")}
      </Badge>
    );
  return (
    <span className="flex flex-wrap gap-1">
      {r.category_ids.map((id) => {
        const c = categories.find((x) => x.id === id);
        if (!c) return null;
        const name = c.archived_at
          ? t("expenses.outcome.archived", { name: c.name })
          : c.name;
        const tracker = c.tracker_id
          ? trackers.find((tr) => tr.id === c.tracker_id)
          : undefined;
        return (
          <Badge key={id}>
            {tracker && `${tracker.name} › `}
            {c.emoji} {name}
          </Badge>
        );
      })}
    </span>
  );
}

type Props = {
  rule: Rule;
  /** The month the Rules tab was opened from: the matched link keeps it for the way back. */
  month: string;
  categories: Category[];
  trackers: Tracker[];
  /** Closes the view without giving focus back (a link inside it navigates away). */
  onClose: () => void;
  /** Gives focus back to the rule's row once the view has closed. */
  returnFocus: () => void;
  /** The rule as its edit saved it, shown until the list has read it again. */
  onSaved: (rule: Rule) => void;
};

/**
 * A rule's view (row view dialog, spec §2.2): its name, what it matches and does, its
 * schedule and month, and what it matched. Every rule has a pencil, which edits it in place.
 */
export function RuleView({
  rule: r,
  month,
  categories,
  trackers,
  onClose,
  returnFocus,
  onSaved,
}: Props) {
  const { t, i18n } = useTranslation();
  const locale = useLocale();
  const words = displayLocale(i18n.language, locale);
  const shift = useShiftWords();
  const label = r.label?.trim();
  const tracker = ruleTracker(r, categories, trackers);

  const subtitle = (label || !r.enabled || r.paused) && (
    <span className="flex flex-wrap items-center gap-2">
      {label && <code className="font-mono text-xs">{r.pattern}</code>}
      {!r.enabled && <Badge>{t("expenses.rules.view.off")}</Badge>}
      {r.paused && <Badge tone="warning">{t("expenses.rules.paused")}</Badge>}
    </span>
  );

  // Opens exactly what the Rules tab's count opens; the view closes as it goes.
  const matched =
    r.matched_this_year > 0 ? (
      <Link
        to="/expenses/{-$tab}"
        params={{ tab: undefined }}
        search={{ month, rule: r.id, year: r.matched_year }}
        onClick={onClose}
        className="link"
      >
        {t("expenses.rules.matchedLink", {
          count: r.matched_this_year,
          name: ruleTitle(r, locale, t),
          year: r.matched_year,
        })}
      </Link>
    ) : (
      <span className="flex flex-col gap-1">
        <span>{t("expenses.rules.view.noneIn", { year: r.matched_year })}</span>
        {/* A tracker's rule can work and still list nothing here. */}
        {tracker && (
          <Link
            to="/trackers/{-$tab}"
            params={{ tab: tracker.id }}
            onClick={onClose}
            className="link"
          >
            {t("expenses.rules.trackerOnly", { name: tracker.name })}
          </Link>
        )}
      </span>
    );

  const lastMatch =
    r.last_match &&
    new Intl.DateTimeFormat(words, {
      day: "numeric",
      month: "long",
      year: "numeric",
      timeZone: "UTC",
    }).format(new Date(`${r.last_match}T00:00:00Z`));

  return (
    <RowViewDialog
      title={ruleName(r)}
      subtitle={subtitle}
      onClose={onClose}
      returnFocus={returnFocus}
      editLabel={t("expenses.remember.editTitle")}
      renderEditor={(back) => (
        <RememberDialog
          open
          onClose={back}
          month={month}
          mode={{ kind: "edit", rule: r }}
          onSaved={onSaved}
        />
      )}
    >
      <DetailList
        items={[
          {
            label: t("expenses.rules.view.matches"),
            value: <code className="font-mono text-[13px]">{r.pattern}</code>,
          },
          {
            label: t("expenses.rules.amount"),
            value: r.amount ? (
              <span className="tabular-nums">
                {ruleAmount(r.amount, locale)}
              </span>
            ) : (
              t("expenses.rules.view.anyAmount")
            ),
          },
          {
            label: t("expenses.rules.outcome"),
            value: (
              <RuleOutcome
                rule={r}
                categories={categories}
                trackers={trackers}
              />
            ),
          },
          {
            label: t("expenses.rules.recurring"),
            value: r.is_recurring && formatSchedule(r.schedule, words, t),
          },
          { label: t("expenses.rules.countsIn"), value: shift(r) },
          { label: t("expenses.rules.matched"), value: matched },
          { label: t("expenses.rules.lastMatch"), value: lastMatch },
        ]}
      />
    </RowViewDialog>
  );
}
