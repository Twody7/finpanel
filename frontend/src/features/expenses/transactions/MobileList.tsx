import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { Category } from "@/features/categories/useCategories";
import { useLocale } from "@/features/household/useLocale";
import { sign } from "@/shared/decimal";
import { displayLocale, formatMoney } from "@/shared/format";
import { Badge } from "@/shared/ui/Badge";
import { Switch } from "@/shared/ui/Switch";
import type { Txn } from "../api";
import { BottomSheet } from "./BottomSheet";
import { OutcomeLabel, RuleBadge } from "./OutcomeTag";
import {
  filterOptions,
  optionsForRow,
  type PickerOption,
} from "./pickerOptions";

type Props = {
  rows: Txn[];
  categories: Category[];
  showAccount: boolean;
  onPick: (row: Txn, option: PickerOption) => void;
  onRemember: (row: Txn, option: PickerOption) => void;
  onClear: (row: Txn) => void;
  selectMode: boolean;
  selected: ReadonlySet<string>;
  onToggleSelect: (row: Txn) => void;
};

const optionText = (o: PickerOption) =>
  o.kind === "category" ? `${o.emoji} ${o.label}` : o.label;

/** The phone's transaction list: tap a row for the full picker, or a chip for a suggestion. */
export function MobileList({
  rows,
  categories,
  showAccount,
  onPick,
  onRemember,
  onClear,
  selectMode,
  selected,
  onToggleSelect,
}: Props) {
  const { t, i18n } = useTranslation();
  const locale = useLocale();
  const words = displayLocale(i18n.language, locale);
  const [sheetId, setSheetId] = useState<string>();
  const [query, setQuery] = useState("");
  const [learn, setLearn] = useState(false);
  const sheetRow = rows.find((r) => r.id === sheetId);
  const optionsOf = (row: Txn) => optionsForRow({ row, categories, locale, t });
  const sheetOptions = useMemo(
    () =>
      sheetRow
        ? filterOptions(
            optionsForRow({ row: sheetRow, categories, locale, t }),
            query,
          )
        : [],
    [sheetRow, categories, locale, t, query],
  );
  const close = () => setSheetId(undefined);
  const open = (row: Txn) => {
    setQuery("");
    setLearn(false);
    setSheetId(row.id);
  };
  const choose = (row: Txn, option: PickerOption) => {
    close();
    if (learn) onRemember(row, option);
    else onPick(row, option);
  };

  return (
    <>
      <ul className="mt-3 divide-y divide-text-muted/10">
        {rows.map((r) => {
          const date = new Intl.DateTimeFormat(words, {
            day: "numeric",
            month: "short",
            timeZone: "UTC",
          }).format(new Date(`${r.effective_date}T00:00:00Z`));
          const amount = formatMoney(r.amount, r.currency, locale, {
            signDisplay: "exceptZero",
          });
          const pending = r.status === "pending";
          const sorted = r.classification !== null;
          const body = (
            <>
              <span className="flex items-baseline justify-between gap-3">
                <span className="truncate">{r.description}</span>
                <span
                  className={`shrink-0 tabular-nums ${sign(r.amount) > 0 ? "text-positive" : ""}`}
                >
                  {amount}
                </span>
              </span>
              <span className="flex items-center gap-2 text-xs text-text-muted">
                <span className="shrink-0">
                  {date}
                  {showAccount && ` · ${r.account_name}`}
                </span>
                <span className="min-w-0 truncate">
                  {pending ? (
                    <>
                      <Badge tone="warning">
                        {t("expenses.outcome.pending")}
                      </Badge>{" "}
                      {t("expenses.outcome.sortOnceBooked")}
                    </>
                  ) : sorted ? (
                    <>
                      <span aria-hidden="true">✓ </span>
                      <OutcomeLabel row={r} categories={categories} />
                    </>
                  ) : (
                    `${t("expenses.picker.choose")} ›`
                  )}
                </span>
                {!pending && <RuleBadge row={r} />}
              </span>
            </>
          );
          const chips = pending
            ? []
            : optionsOf(r).filter(
                (o) => o.kind === "category" && o.group === "shortlist",
              );
          return (
            <li key={r.id} className="py-1">
              {pending ? (
                <div className="flex min-h-11 flex-col justify-center gap-0.5 px-1 text-sm text-text-muted">
                  {body}
                </div>
              ) : selectMode ? (
                <label className="flex min-h-11 items-center gap-3 px-1 text-sm">
                  <input
                    type="checkbox"
                    className="h-5 w-5 shrink-0"
                    checked={selected.has(r.id)}
                    onChange={() => onToggleSelect(r)}
                    aria-label={t("expenses.table.select", {
                      description: r.description,
                    })}
                  />
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    {body}
                  </span>
                </label>
              ) : (
                <button
                  type="button"
                  onClick={() => open(r)}
                  className={`flex min-h-11 w-full flex-col justify-center gap-0.5 rounded px-1 text-left text-sm ${sorted ? "text-text-muted" : ""}`}
                >
                  {body}
                </button>
              )}
              {!selectMode && !sorted && chips.length > 0 && (
                <div className="flex flex-wrap gap-2 px-1 pb-1 pt-1">
                  {chips.map((o) => (
                    <button
                      key={o.key}
                      type="button"
                      onClick={() => onPick(r, o)}
                      className="min-h-11 rounded-full bg-surface px-4 text-sm ring-1 ring-inset ring-text-muted/20"
                    >
                      {optionText(o)}
                    </button>
                  ))}
                </div>
              )}
            </li>
          );
        })}
      </ul>
      <BottomSheet
        open={!!sheetRow}
        onClose={close}
        title={sheetRow?.description ?? ""}
      >
        {sheetRow && (
          <>
            <input
              type="search"
              aria-label={t("expenses.mobile.search")}
              placeholder={t("expenses.mobile.search")}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              className="min-h-11 rounded border border-text-muted/30 bg-surface px-3 text-base outline-none focus-visible:ring-2 focus-visible:ring-accent/60"
            />
            <Switch
              checked={learn}
              onChange={setLearn}
              label={t("expenses.mobile.remember")}
            />
            <ul className="-mx-1 flex min-h-0 flex-1 flex-col overflow-y-auto">
              {sheetOptions.length === 0 && (
                <li className="px-3 py-2 text-sm text-text-muted">
                  {t("expenses.picker.noMatch")}
                </li>
              )}
              {sheetOptions.map((o) => (
                <li key={o.key}>
                  <button
                    type="button"
                    onClick={() => choose(sheetRow, o)}
                    className="min-h-11 w-full rounded px-3 text-left text-sm hover:bg-surface-muted"
                  >
                    {optionText(o)}
                  </button>
                </li>
              ))}
            </ul>
            {sheetRow.classification !== null && (
              <button
                type="button"
                onClick={() => {
                  close();
                  onClear(sheetRow);
                }}
                className="min-h-11 w-full rounded border border-text-muted/30 bg-surface px-3 text-sm"
              >
                {t("expenses.menu.clear")}
              </button>
            )}
          </>
        )}
      </BottomSheet>
    </>
  );
}
