import { forwardRef } from "react";
import { useTranslation } from "react-i18next";
import type { Category } from "@/features/categories/useCategories";
import { useLocale } from "@/features/household/useLocale";
import { displayLocale, formatMoney } from "@/shared/format";
import { sign } from "@/shared/decimal";
import { Badge } from "@/shared/ui/Badge";
import type { Txn } from "../api";
import { CategoryPicker } from "./CategoryPicker";
import { OutcomeLabel, RuleNote } from "./OutcomeTag";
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
    // Sorted and pending rows step back so the ones still to do lead; a selected row keeps
    // body text, because muted text on the primary tint falls short of AA.
    const recede = (sorted || pending) && !p.selected;
    const meta = [r.remittance_information, p.showAccount && r.account_name]
      .filter(Boolean)
      .join(" · ");
    return (
      <tr
        aria-selected={p.selected}
        onClick={p.onActivate}
        // Focus landing anywhere in a row (Tab, a click, a test's .focus()) makes it the active row.
        onFocus={p.onActivate}
        // The active row (the one the keys act on) carries a primary bar on its leading edge,
        // whether or not it is also selected.
        className={`border-t border-border transition-colors first:border-t-0 ${p.selected ? "bg-primary-subtle" : "hover:bg-surface-subtle/60"} ${p.active ? "shadow-[inset_3px_0_0_rgb(var(--primary))]" : ""} ${recede ? "text-text-muted" : "text-text"}`}
      >
        {/* Text cells start 10px down and the controls' cells 4px: a 32px control centred
            on the same line as the first line of text, so each row reads straight across. */}
        <td role="gridcell" className="py-2.5 pl-4 pr-2 align-top">
          <span className="flex h-5 items-center">
            <input
              type="checkbox"
              tabIndex={-1}
              checked={p.selected}
              onChange={p.onToggleSelect}
              aria-label={t("expenses.table.select", {
                description: r.description,
              })}
            />
          </span>
        </td>
        <td
          role="gridcell"
          className="whitespace-nowrap px-3 py-2.5 align-top text-xs leading-5 tabular-nums text-text-muted"
        >
          {sorted && <span aria-hidden="true">✓ </span>}
          {date}
          {!pending && <RuleNote row={r} />}
        </td>
        <td role="gridcell" className="px-3 py-2.5 align-top">
          <div
            className={`truncate leading-5 ${sorted || pending ? "" : "font-medium"}`}
            title={r.description}
          >
            {r.description}
          </div>
          {meta && (
            <div
              className="truncate text-xs text-text-muted"
              title={r.remittance_information ?? undefined}
            >
              {meta}
            </div>
          )}
        </td>
        <td
          role="gridcell"
          className={`whitespace-nowrap px-3 py-2.5 text-right align-top font-medium leading-5 tabular-nums ${sign(r.amount) > 0 ? "text-success" : ""}`}
        >
          {amount}
        </td>
        {/* py-1: the trigger's own border and padding put its text on the row's first line. */}
        <td role="gridcell" className="px-2 py-1 align-top">
          {pending ? (
            <span
              ref={ref}
              tabIndex={p.active ? 0 : -1}
              className="flex min-h-8 items-center gap-2 rounded-md px-0.5 text-xs text-text-muted"
            >
              <Badge tone="warning">{t("expenses.outcome.pending")}</Badge>
              {t("expenses.outcome.sortOnceBooked")}
            </span>
          ) : (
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
              quiet={sorted}
              options={p.options}
              open={p.open}
              query={p.query}
              activeOption={p.activeOption}
              tabIndex={p.active ? 0 : -1}
              onToggle={p.onTogglePicker}
              onPick={p.onPick}
              onHover={p.onHoverOption}
            />
          )}
        </td>
        <td role="gridcell" className="py-1 pl-1 pr-3 align-top">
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
