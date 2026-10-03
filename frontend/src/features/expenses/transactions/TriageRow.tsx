import { forwardRef } from "react";
import { useTranslation } from "react-i18next";
import type { Category } from "@/features/categories/useCategories";
import { useLocale } from "@/features/household/useLocale";
import { displayLocale, formatMoney } from "@/shared/format";
import { sign } from "@/shared/decimal";
import { Badge } from "@/shared/ui/Badge";
import type { Txn } from "../api";
import { CategoryPicker } from "./CategoryPicker";
import { OutcomeLabel, RuleBadge } from "./OutcomeTag";
import type { PickerOption } from "./pickerOptions";
import { RowMenu, type MenuItem } from "./RowMenu";

type Props = {
  row: Txn;
  active: boolean;
  selected: boolean;
  showAccount: boolean;
  categories: Category[];
  options: PickerOption[];
  open: boolean;
  query: string;
  activeOption: number;
  onActivate: () => void;
  onToggleSelect: () => void;
  onTogglePicker: () => void;
  onPick: (o: PickerOption) => void;
  onHoverOption: (n: number) => void;
  onClear: () => void;
  menuOpen: boolean;
  onMenuOpenChange: (open: boolean) => void;
  onEditRule?: () => void;
  onRemember?: () => void;
};

export const TriageRow = forwardRef<HTMLElement, Props>(
  function TriageRow(p, ref) {
    const { t, i18n } = useTranslation();
    const householdLocale = useLocale();
    const words = displayLocale(i18n.language, householdLocale);
    const r = p.row;
    const date = new Intl.DateTimeFormat(words, {
      day: "numeric",
      month: "short",
      timeZone: "UTC",
    }).format(new Date(`${r.effective_date}T00:00:00Z`));
    const amount = formatMoney(r.amount, r.currency, householdLocale, {
      signDisplay: "exceptZero",
    });
    const pending = r.status === "pending";
    const sorted = r.classification !== null;
    const label = t("expenses.picker.label", {
      description: r.description,
      amount,
      date,
    });
    const menuItems: MenuItem[] = [];
    if (r.rule && p.onEditRule)
      menuItems.push({
        label: t("expenses.menu.editRule"),
        onSelect: p.onEditRule,
      });
    if (sorted && r.status === "booked" && p.onRemember)
      menuItems.push({
        label: t("expenses.menu.remember"),
        onSelect: p.onRemember,
      });
    // Unpair and Clear are the same call: the API releases the peer along with the outcome.
    if (r.transfer_peer)
      menuItems.push({
        label: t("expenses.menu.unpair"),
        onSelect: p.onClear,
      });
    if (sorted)
      menuItems.push({ label: t("expenses.menu.clear"), onSelect: p.onClear });
    const outcomeTitle =
      r.classification === "categorised"
        ? p.categories.find((c) => c.id === r.category_id)?.name
        : undefined;
    return (
      <tr
        aria-selected={p.selected}
        onClick={p.onActivate}
        // Focus landing anywhere in a row (Tab, a click, a test's .focus()) makes it the active row.
        onFocus={p.onActivate}
        className={`border-t border-text-muted/10 ${p.active ? "shadow-[inset_3px_0_0_rgb(var(--accent))]" : ""} ${sorted || pending ? "text-text-muted" : ""}`}
      >
        <td role="gridcell" className="px-2 py-2 align-top">
          <input
            type="checkbox"
            tabIndex={-1}
            checked={p.selected}
            onChange={p.onToggleSelect}
            aria-label={t("expenses.table.select", {
              description: r.description,
            })}
          />
        </td>
        <td
          role="gridcell"
          className="whitespace-nowrap px-2 py-2 align-top tabular-nums"
        >
          {sorted && <span aria-hidden="true">✓ </span>}
          {date}
        </td>
        <td role="gridcell" className="px-2 py-2 align-top">
          <div className="truncate" title={r.description}>
            {r.description}
          </div>
          <div
            className="truncate text-xs text-text-muted"
            title={r.remittance_information ?? undefined}
          >
            {r.remittance_information}
            {p.showAccount && ` · ${r.account_name}`}
          </div>
        </td>
        <td
          role="gridcell"
          className={`whitespace-nowrap px-2 py-2 text-right align-top tabular-nums ${sign(r.amount) > 0 ? "text-positive" : ""}`}
        >
          {amount}
        </td>
        {/* py-1: the trigger's own border and padding put its text on the row's first line. */}
        <td role="gridcell" className="px-2 py-1 align-top">
          {pending ? (
            <span
              ref={ref}
              tabIndex={p.active ? 0 : -1}
              className="flex items-center gap-2 py-1 text-sm"
            >
              <Badge tone="warning">{t("expenses.outcome.pending")}</Badge>
              {t("expenses.outcome.sortOnceBooked")}
            </span>
          ) : (
            // The badge goes under the picker, so the picker keeps the column's whole width.
            <div className="flex flex-col items-start gap-1">
              <CategoryPicker
                ref={ref as React.Ref<HTMLButtonElement>}
                id={`pick-${r.id}`}
                label={label}
                display={
                  sorted ? (
                    <OutcomeLabel row={r} categories={p.categories} />
                  ) : (
                    t("expenses.picker.choose")
                  )
                }
                displayTitle={sorted ? outcomeTitle : undefined}
                options={p.options}
                open={p.open}
                query={p.query}
                activeOption={p.activeOption}
                tabIndex={p.active ? 0 : -1}
                onToggle={p.onTogglePicker}
                onPick={p.onPick}
                onHover={p.onHoverOption}
              />
              <RuleBadge row={r} />
            </div>
          )}
        </td>
        <td role="gridcell" className="px-1 py-2 align-top">
          <RowMenu
            label={t("expenses.menu.label", { description: r.description })}
            items={menuItems}
            tabbable={p.active}
            open={p.menuOpen}
            onOpenChange={p.onMenuOpenChange}
          />
        </td>
      </tr>
    );
  },
);
