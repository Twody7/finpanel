import { useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { ArrowLeftRight, Ban, Search, Wand2 } from "lucide-react";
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
import { RememberDialog } from "../RememberDialog";
import { RowMenu } from "../transactions/RowMenu";
import { ruleAmount, ruleName, ruleTitle } from "./ruleName";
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
  // The tracker a rule's categories belong to: what its outcome names, and what its search
  // answers to.
  const trackerOf = (r: Rule) =>
    trackers.find(
      (tr) =>
        tr.id ===
        categories.find((c) => r.category_ids.includes(c.id) && c.tracker_id)
          ?.tracker_id,
    );
  const { update, remove } = useRuleMutations();
  const [search, setSearch] = useState("");
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const [editing, setEditing] = useState<Rule | null>(null);
  const [deleting, setDeleting] = useState<Rule | null>(null);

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

  const chipIcon = "h-3 w-3 text-text-muted";
  function outcome(r: Rule) {
    if (r.action === "transfer")
      return (
        <Badge
          icon={<ArrowLeftRight aria-hidden="true" className={chipIcon} />}
        >
          {t("expenses.outcome.transfer")}
        </Badge>
      );
    if (r.action === "exclude")
      return (
        <Badge icon={<Ban aria-hidden="true" className={chipIcon} />}>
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
                  return (
                    // The cap lets `truncate` work in a cell that has no width of its own.
                    <span
                      className="flex min-w-0 max-w-[18rem] flex-col"
                      title={label ? `${label} · ${r.pattern}` : r.pattern}
                    >
                      {label && (
                        <span
                          className={`truncate text-sm font-medium ${r.enabled ? "text-text" : "text-text-muted"}`}
                        >
                          {label}
                        </span>
                      )}
                      <code
                        className={
                          label
                            ? "truncate font-mono text-xs text-text-muted"
                            : `truncate font-mono text-[13px] ${r.enabled ? "font-medium text-text" : "text-text-muted"}`
                        }
                      >
                        {r.pattern}
                      </code>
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
                    {outcome(r)}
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
                  const earlier = r.month_shift.months_earlier ?? 0;
                  const day = r.month_shift.next_month_from_day;
                  if (earlier <= 0 && day == null) return null;
                  return (
                    <span className={`whitespace-nowrap ${muted(r)}`}>
                      <Badge>
                        {earlier > 0
                          ? t("expenses.rules.shiftEarlier", { count: earlier })
                          : t("expenses.rules.shiftNext", { day })}
                      </Badge>
                    </span>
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
                        label: t("expenses.rules.edit"),
                        onSelect: () => setEditing(r),
                      },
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
      {editing && (
        <RememberDialog
          key={editing.id}
          open
          onClose={() => setEditing(null)}
          month={month}
          mode={{ kind: "edit", rule: editing }}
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
