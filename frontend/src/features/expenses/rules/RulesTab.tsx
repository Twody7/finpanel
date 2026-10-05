import { useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { ArrowLeftRight, Ban, Search, Wand2 } from "lucide-react";
import { useCategories } from "@/features/categories/useCategories";
import { useLocale } from "@/features/household/useLocale";
import { errorMessage } from "@/shared/api/errorMessage";
import { formatDate } from "@/shared/format";
import { Badge } from "@/shared/ui/Badge";
import { Card, SectionHeader } from "@/shared/ui/Card";
import { ConfirmDialog } from "@/shared/ui/ConfirmDialog";
import { EmptyState } from "@/shared/ui/EmptyState";
import { Input } from "@/shared/ui/Input";
import { Switch } from "@/shared/ui/Switch";
import { Table } from "@/shared/ui/Table";
import { useToast } from "@/shared/ui/Toast";
import { useRules, type Rule } from "../api";
import { RememberDialog } from "../RememberDialog";
import { RowMenu } from "../transactions/RowMenu";
import { useRuleMutations } from "./useRuleMutations";

export function RulesTab({ month }: { month: string }) {
  const { t } = useTranslation();
  const locale = useLocale();
  const toast = useToast();
  const rules = useRules();
  const categories = useCategories(true).data ?? [];
  const { update, remove } = useRuleMutations();
  const [search, setSearch] = useState("");
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const [editing, setEditing] = useState<Rule | null>(null);
  const [deleting, setDeleting] = useState<Rule | null>(null);

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (rules.data ?? [])
      .filter((r) => r.pattern.toLowerCase().includes(q))
      .sort((a, b) => a.pattern.localeCompare(b.pattern));
  }, [rules.data, search]);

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
          return (
            <Badge key={id}>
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
                    label={t("expenses.rules.toggle", { pattern: r.pattern })}
                    checked={r.enabled}
                    onChange={(v) => toggle(r, v)}
                  />
                ),
              },
              {
                key: "match",
                header: t("expenses.rules.match"),
                render: (r) => (
                  <code
                    className={`font-mono text-[13px] ${r.enabled ? "font-medium text-text" : "text-text-muted"}`}
                  >
                    {r.pattern}
                  </code>
                ),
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
                render: (r) =>
                  r.is_recurring ? (
                    <Badge>{t("expenses.rules.recurring")}</Badge>
                  ) : null,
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
                render: (r) => (
                  <Link
                    to="/expenses/{-$tab}"
                    params={{ tab: undefined }}
                    search={{ month, view: "all", rule: r.id }}
                    className="link tabular-nums"
                  >
                    {r.matched_this_year}
                  </Link>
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
                    label={t("expenses.menu.label", { description: r.pattern })}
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
