import { useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { useCategories } from "@/features/categories/useCategories";
import { useLocale } from "@/features/household/useLocale";
import { errorMessage } from "@/shared/api/errorMessage";
import { formatDate } from "@/shared/format";
import { Badge } from "@/shared/ui/Badge";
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
        title={t("expenses.rules.empty")}
        body={t("expenses.rules.emptyBody")}
      />
    );

  function outcome(r: Rule) {
    if (r.action === "transfer")
      return <span>⇄ {t("expenses.outcome.transfer")}</span>;
    if (r.action === "exclude")
      return <span>⊘ {t("expenses.rules.exclude")}</span>;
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
    <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-2">
      <div className="rounded-lg bg-surface-muted p-4 xl:col-span-2">
        <div className="mb-3 w-full max-w-sm">
          <Input
            label={t("expenses.rules.search")}
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <Table
          label={t("expenses.rules.label")}
          loading={rules.isPending}
          rows={rows}
          rowKey={(r) => r.id}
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
                <span className={muted(r)}>
                  <code>{r.pattern}</code>
                </span>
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
              key: "matched",
              header: t("expenses.rules.matched"),
              render: (r) => (
                <Link
                  to="/expenses/{-$tab}"
                  params={{ tab: undefined }}
                  search={{ month, view: "all", rule: r.id }}
                  className="text-accent underline"
                >
                  {r.matched_this_year}
                </Link>
              ),
            },
            {
              key: "last",
              header: t("expenses.rules.lastMatch"),
              render: (r) => (
                <span className={muted(r)}>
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
