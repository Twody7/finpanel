import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { Search, Wand2 } from "lucide-react";
import { useCategories } from "@/features/categories/useCategories";
import { useTrackers } from "@/features/trackers/api";
import { useLocale } from "@/features/household/useLocale";
import { errorMessage } from "@/shared/api/errorMessage";
import { compare } from "@/shared/decimal";
import { displayLocale, formatDate } from "@/shared/format";
import { Badge } from "@/shared/ui/Badge";
import { Card, SectionHeader } from "@/shared/ui/Card";
import { ConfirmDialog } from "@/shared/ui/ConfirmDialog";
import { EmptyState } from "@/shared/ui/EmptyState";
import { InfoTip } from "@/shared/ui/InfoTip";
import { Input } from "@/shared/ui/Input";
import { Switch } from "@/shared/ui/Switch";
import { Table } from "@/shared/ui/Table";
import { useToast } from "@/shared/ui/Toast";
import { useRules, type Rule } from "../api";
import { RowMenu } from "../transactions/RowMenu";
import { ruleAmount, ruleName, ruleTitle } from "./ruleName";
import { RuleOutcome, RuleView, ruleTracker, useShiftWords } from "./RuleView";
import { scheduleParts } from "./schedule";
import { useRuleMutations } from "./useRuleMutations";

/**
 * By name, then by match text; two rules on one text sit together, the one for any amount
 * first, then by amount (compared as decimals, never as strings).
 */
function byName(a: Rule, b: Rule): number {
  const named =
    ruleName(a).localeCompare(ruleName(b), undefined, {
      sensitivity: "base",
    }) || a.pattern.localeCompare(b.pattern);
  if (named) return named;
  if (!a.amount || !b.amount) return (a.amount ? 1 : 0) - (b.amount ? 1 : 0);
  return (
    a.amount.currency.localeCompare(b.amount.currency) ||
    compare(a.amount.value, b.amount.value)
  );
}

export function RulesTab({ month }: { month: string }) {
  const { t, i18n } = useTranslation();
  const locale = useLocale();
  const words = displayLocale(i18n.language, locale);
  const toast = useToast();
  const rules = useRules();
  const categories = useCategories(true, { includeTrackers: true }).data ?? [];
  const trackers = useTrackers(true).data ?? [];
  const trackerOf = (r: Rule) => ruleTracker(r, categories, trackers);
  const shift = useShiftWords();
  const { update, remove } = useRuleMutations();
  const [search, setSearch] = useState("");
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<Rule | null>(null);

  // The rule whose view is open. It follows the list by id while the list holds it, and keeps
  // its last copy once it doesn't. After an edit's Save it is the saved rule (`savedAt`) until
  // the list has read again: the list's copy from before the save is never shown.
  const [viewing, setViewing] = useState<{ rule: Rule; savedAt?: number }>();
  const listedView =
    viewing && (!viewing.savedAt || rules.dataUpdatedAt > viewing.savedAt)
      ? rules.data?.find((r) => r.id === viewing.rule.id)
      : undefined;
  const viewRule = listedView ?? viewing?.rule;
  useEffect(() => {
    if (listedView && viewing && listedView !== viewing.rule)
      setViewing({ rule: listedView });
  }, [listedView, viewing]);
  const openView = (rule: Rule) => {
    setMenuFor(null);
    setViewing({ rule });
  };
  // Each row's name button, by rule id: where focus goes back once its view has closed. A
  // rule no longer listed (deleted, or filtered out by an edit) gives it to the search.
  const names = useRef(new Map<string, HTMLButtonElement>());
  const searchRef = useRef<HTMLInputElement>(null);
  const returnFocusTo = (id: string) => () => {
    const name = names.current.get(id);
    (name?.isConnected ? name : searchRef.current)?.focus();
  };

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (rules.data ?? [])
      .filter((r) =>
        [r.pattern, r.label ?? "", trackerOf(r)?.name ?? ""].some((s) =>
          s.toLowerCase().includes(q),
        ),
      )
      .sort(byName);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- trackerOf reads these two
  }, [rules.data, search, categories, trackers]);

  if (!rules.isPending && (rules.data ?? []).length === 0)
    return (
      <EmptyState
        icon={<Wand2 />}
        title={t("expenses.rules.empty")}
        body={t("expenses.rules.emptyBody")}
      />
    );

  function toggle(r: Rule, enabled: boolean) {
    // Disabling only stops future matching; it must never unsort what the rule already sorted.
    update.mutate(
      { id: r.id, patch: { enabled, apply: enabled } },
      {
        onError: (e) =>
          toast.push({ kind: "error", message: errorMessage(e, t) }),
      },
    );
  }

  const muted = (r: Rule) => (r.enabled ? "" : "text-text-muted");

  return (
    <div className="flex flex-col gap-6">
      <Card padded={false} className="flex flex-col pb-2">
        <SectionHeader
          title={t("expenses.rules.label")}
          description={t("expenses.rules.description")}
          className="px-4 pb-3 pt-4 sm:px-5 sm:pt-5"
          actions={
            <div className="relative w-full sm:w-64">
              <Search
                aria-hidden="true"
                className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-text-muted"
              />
              <Input
                ref={searchRef}
                label={t("expenses.rules.search")}
                hideLabel
                placeholder={t("expenses.rules.search")}
                type="search"
                className="w-full pl-9"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
          }
        />
        {/* Cells carry 12px of their own; this inset brings the first column under the title. */}
        <div className="px-1 sm:px-2">
          <Table
            label={t("expenses.rules.label")}
            loading={rules.isPending}
            rows={rows}
            rowKey={(r) => r.id}
            empty={t("expenses.rules.noMatch", { query: search.trim() })}
            onOpenRow={openView}
            controlColumns={["enabled", "matched", "menu"]}
            columns={[
              {
                key: "enabled",
                header: t("expenses.rules.enabled"),
                render: (r) => (
                  <Switch
                    hideLabel
                    label={t("expenses.rules.toggle", {
                      pattern: ruleTitle(r, locale, t),
                    })}
                    checked={r.enabled}
                    onChange={(v) => toggle(r, v)}
                  />
                ),
              },
              {
                key: "rule",
                header: t("expenses.rules.rule"),
                render: (r) => {
                  const label = r.label?.trim();
                  const pattern = (
                    <code
                      className={
                        label
                          ? "truncate font-mono text-xs text-text-muted"
                          : `truncate font-mono text-[13px] ${r.enabled ? "font-medium text-text" : "text-text-muted"}`
                      }
                    >
                      {r.pattern}
                    </code>
                  );
                  return (
                    // The cap lets `truncate` work in a cell that has no width of its own.
                    <span
                      className="flex min-w-0 max-w-[18rem] flex-col items-start"
                      title={label ? `${label} · ${r.pattern}` : r.pattern}
                    >
                      {/* The row's one opener (its name), styled as the text it replaces. */}
                      <button
                        type="button"
                        aria-haspopup="dialog"
                        ref={(el) => {
                          if (el) names.current.set(r.id, el);
                          else names.current.delete(r.id);
                        }}
                        onClick={() => openView(r)}
                        className="flex min-w-0 max-w-full rounded-sm text-left"
                      >
                        {label ? (
                          <span
                            className={`truncate text-sm font-medium ${r.enabled ? "text-text" : "text-text-muted"}`}
                          >
                            {label}
                          </span>
                        ) : (
                          pattern
                        )}
                      </button>
                      {label && pattern}
                    </span>
                  );
                },
              },
              {
                key: "amount",
                header: t("expenses.rules.amount"),
                align: "right",
                // Blank for a rule that matches any amount; signed like the entries it matches.
                render: (r) =>
                  r.amount ? (
                    <span
                      className={`whitespace-nowrap tabular-nums ${muted(r)}`}
                    >
                      {ruleAmount(r.amount, locale)}
                    </span>
                  ) : null,
              },
              {
                key: "outcome",
                header: t("expenses.rules.outcome"),
                render: (r) => (
                  <span
                    className={`flex flex-wrap items-center gap-2 ${muted(r)}`}
                  >
                    <RuleOutcome
                      rule={r}
                      categories={categories}
                      trackers={trackers}
                    />
                    {r.paused && (
                      <Badge tone="warning">{t("expenses.rules.paused")}</Badge>
                    )}
                  </span>
                ),
              },
              {
                key: "recurring",
                header: t("expenses.rules.recurring"),
                render: (r) => {
                  if (!r.is_recurring) return null;
                  const { frequency, months } = scheduleParts(
                    r.schedule,
                    words,
                    t,
                    { short: true },
                  );
                  return (
                    <span
                      className={`flex flex-col items-start gap-1 ${muted(r)}`}
                    >
                      <Badge>
                        {months ? frequency : t("expenses.rules.recurring")}
                      </Badge>
                      {months && (
                        <span
                          className={`text-xs text-text-muted ${r.schedule.frequency === "custom" ? "leading-snug" : "whitespace-nowrap"}`}
                        >
                          {months}
                        </span>
                      )}
                    </span>
                  );
                },
              },
              {
                key: "countsIn",
                header: t("expenses.rules.countsIn"),
                render: (r) => {
                  const words = shift(r);
                  return (
                    words && (
                      <span className={`whitespace-nowrap ${muted(r)}`}>
                        <Badge>{words}</Badge>
                      </span>
                    )
                  );
                },
              },
              {
                key: "matched",
                header: t("expenses.rules.matched"),
                align: "right",
                // Opens exactly what it counted: the rule's entries for that year (rule
                // mode), keeping the month for the way back. Nothing to open at 0.
                render: (r) =>
                  r.matched_this_year > 0 ? (
                    <Link
                      to="/expenses/{-$tab}"
                      params={{ tab: undefined }}
                      search={{ month, rule: r.id, year: r.matched_year }}
                      aria-label={t("expenses.rules.matchedLink", {
                        count: r.matched_this_year,
                        name: ruleTitle(r, locale, t),
                        year: r.matched_year,
                      })}
                      className="link tabular-nums"
                    >
                      {r.matched_this_year}
                    </Link>
                  ) : (
                    <span className="inline-flex items-center gap-1">
                      <span className="tabular-nums text-text-muted">0</span>
                      {(() => {
                        // A tracker's rule can work and still list nothing here: its
                        // entries are on the tracker's accounts or in a side not counted.
                        const tracker = trackerOf(r);
                        return (
                          tracker && (
                            <InfoTip
                              label={t("expenses.rules.trackerOnlyLabel")}
                              tip={
                                <Link
                                  to="/trackers/{-$tab}"
                                  params={{ tab: tracker.id }}
                                  className="link"
                                >
                                  {t("expenses.rules.trackerOnly", {
                                    name: tracker.name,
                                  })}
                                </Link>
                              }
                            />
                          )
                        );
                      })()}
                    </span>
                  ),
              },
              {
                key: "last",
                header: t("expenses.rules.lastMatch"),
                render: (r) => (
                  <span className="whitespace-nowrap text-xs text-text-muted">
                    {r.last_match
                      ? formatDate(`${r.last_match}T00:00:00Z`, locale, {
                          day: "2-digit",
                          month: "2-digit",
                          year: "numeric",
                          timeZone: "UTC",
                        })
                      : ""}
                  </span>
                ),
              },
              {
                key: "menu",
                header: "",
                align: "right",
                render: (r) => (
                  <RowMenu
                    label={t("expenses.menu.label", {
                      description: ruleTitle(r, locale, t),
                    })}
                    tabbable
                    open={menuFor === r.id}
                    onOpenChange={(o) => setMenuFor(o ? r.id : null)}
                    items={[
                      {
                        label: t("expenses.rules.delete"),
                        onSelect: () => setDeleting(r),
                      },
                    ]}
                  />
                ),
              },
            ]}
          />
        </div>
      </Card>
      {viewing && viewRule && (
        <RuleView
          key={viewing.rule.id}
          rule={viewRule}
          month={month}
          categories={categories}
          trackers={trackers}
          onClose={() => setViewing(undefined)}
          returnFocus={returnFocusTo(viewing.rule.id)}
          onSaved={(rule) => setViewing({ rule, savedAt: Date.now() })}
        />
      )}
      <ConfirmDialog
        open={deleting !== null}
        title={t("expenses.rules.deleteTitle")}
        body={t("expenses.rules.deleteBody")}
        confirmLabel={t("expenses.rules.deleteConfirm")}
        loading={remove.isPending}
        onCancel={() => setDeleting(null)}
        onConfirm={() => {
          if (!deleting) return;
          remove.mutate(deleting.id, {
            onSuccess: () => setDeleting(null),
            onError: (e) =>
              toast.push({ kind: "error", message: errorMessage(e, t) }),
          });
        }}
      />
    </div>
  );
}
