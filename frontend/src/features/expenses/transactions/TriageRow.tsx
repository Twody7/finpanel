import { forwardRef } from "react";
import { useTranslation } from "react-i18next";
import type { Category } from "@/features/categories/useCategories";
import { useLocale } from "@/features/household/useLocale";
import { displayLocale, formatMoney } from "@/shared/format";
import { sign } from "@/shared/decimal";
import { Badge } from "@/shared/ui/Badge";
import type { Txn } from "../api";
import { CategoryPicker } from "./CategoryPicker";
import { RuleIcon, useOutcomeParts } from "./OutcomeTag";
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
        // The pattern in the item's name: keyboard users reach it here, not by hovering.
        label: t("expenses.menu.editRule", { pattern: r.rule.pattern }),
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
    const outcome = useOutcomeParts(r, p.categories);
    // A rule or the transfer matcher sorted it: the rule column says so, and the picker
    // points at that, so the reason is heard with the outcome.
    const ruleId =
      !pending &&
      (r.triage_source === "rule" || r.triage_source === "transfer_match")
        ? `rule-${r.id}`
        : undefined;
    // Sorted and pending rows step back so the ones still to do lead; a selected row keeps
    // body text, because muted text on the primary tint falls short of AA.
    const recede = (sorted || pending) && !p.selected;
    // Date, meta and the pending note are muted, except on a selected row (see above).
    const muted = p.selected ? "" : "text-text-muted";
    const meta = [r.remittance_information, p.showAccount && r.account_name]
      .filter(Boolean)
      .join(" · ");
    // Money between the household's own accounts is neither in nor out: never green.
    const income = sign(r.amount) > 0 && r.classification !== "transfer";
    return (
      <tr
        aria-selected={p.selected}
        onClick={p.onActivate}
        // Focus landing anywhere in a row (Tab, a click, a test's .focus()) makes it the active row.
        onFocus={p.onActivate}
        // The active row (the one the keys act on) carries a primary bar on its leading edge,
        // whether or not it is also selected.
        // One fixed 48px line: every cell centred and truncating, its full text in a title.
        className={`h-12 border-t border-border transition-colors first:border-t-0 ${p.selected ? "bg-primary-subtle" : "hover:bg-surface-subtle/60"} ${p.active ? "shadow-[inset_3px_0_0_rgb(var(--primary))]" : ""} ${recede ? "text-text-muted" : "text-text"}`}
      >
        <td role="gridcell" className="pl-4 pr-2 align-middle">
          <span className="flex items-center">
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
          title={date}
          className={`truncate px-3 align-middle text-xs leading-5 tabular-nums ${muted}`}
        >
          {date}
        </td>
        <td role="gridcell" className="px-3 align-middle">
          {/* The meta shares the line and gives way first: the description keeps up to
              ~65% of the cell before it truncates too. */}
          <div
            className="flex min-w-0 items-baseline gap-2 leading-5"
            title={meta ? `${r.description} · ${meta}` : r.description}
          >
            <span
              className={`truncate ${meta ? "max-w-[65%] shrink-0" : ""} ${sorted || pending ? "" : "font-medium"}`}
            >
              {r.description}
            </span>
            {meta && (
              <span className={`min-w-0 truncate text-xs ${muted}`}>
                {meta}
              </span>
            )}
          </div>
        </td>
        <td
          role="gridcell"
          title={amount}
          className={`truncate px-3 text-right align-middle font-medium leading-5 tabular-nums ${income ? "text-success" : ""}`}
        >
          {amount}
        </td>
        <td role="gridcell" className="px-2 align-middle">
          {pending ? (
            <span
              ref={ref}
              tabIndex={p.active ? 0 : -1}
              className={`flex h-8 items-center gap-2 whitespace-nowrap rounded-md px-0.5 text-xs ${muted}`}
            >
              <Badge tone="warning">{t("expenses.outcome.pending")}</Badge>
              <span
                className="min-w-0 truncate"
                title={t("expenses.outcome.sortOnceBooked")}
              >
                {t("expenses.outcome.sortOnceBooked")}
              </span>
            </span>
          ) : (
            <CategoryPicker
              ref={ref as React.Ref<HTMLButtonElement>}
              id={`pick-${r.id}`}
              label={label}
              describedBy={ruleId}
              mark={sorted ? outcome?.mark : undefined}
              display={sorted ? outcome?.text : t("expenses.picker.choose")}
              displayTitle={sorted ? outcome?.text : undefined}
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
        <td role="gridcell" className="align-middle">
          {ruleId && <RuleIcon row={r} id={ruleId} />}
        </td>
        <td role="gridcell" className="pr-3 align-middle">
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
