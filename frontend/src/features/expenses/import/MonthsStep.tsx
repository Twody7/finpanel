import { useTranslation } from "react-i18next";
import { useCategories } from "@/features/categories/useCategories";
import { useHousehold } from "@/features/household/useHousehold";
import { useLocale } from "@/features/household/useLocale";
import { displayLocale, formatMoney } from "@/shared/format";
import { Alert } from "@/shared/ui/Alert";
import { Select } from "@/shared/ui/Select";
import type { ImportPreview, Year } from "../api";
import {
  conflicts,
  duplicateMonths,
  monthFlows,
  type Choices,
} from "./wizardState";
import { sign } from "@/shared/decimal";
import { OPTION_ROW } from "./UploadStep";

type Props = {
  preview: ImportPreview;
  choices: Choices;
  year: number;
  years: number[];
  yearData: Year | undefined;
  checked: (m: number) => boolean;
  isFuture: (m: number) => boolean;
  conflictChoice: Record<string, string>;
  error: string | null;
  onYear: (y: number) => void;
  onToggle: (m: number, on: boolean) => void;
  onConflict: (categoryId: string, sheet: string) => void;
};

export function MonthsStep(p: Props) {
  const { t, i18n } = useTranslation();
  const locale = useLocale();
  const vocab = displayLocale(i18n.language, locale);
  const currency = useHousehold().data?.base_currency ?? "EUR";
  const categoriesQuery = useCategories();
  const categories = categoriesQuery.data ?? [];
  const flows = monthFlows(
    p.preview,
    p.choices,
    p.conflictChoice,
    (id) =>
      categories.find((x) => x.id === id)?.kind === "income"
        ? "income"
        : "expense",
    p.year,
  );
  const duplicates = duplicateMonths(p.preview, p.choices, p.year);
  const monthName = (m: number) =>
    new Intl.DateTimeFormat(vocab, { month: "long", timeZone: "UTC" }).format(
      new Date(Date.UTC(2000, m - 1, 1)),
    );
  return (
    <div className="flex flex-col gap-6">
      {p.error && (
        <Alert tone="danger" role="alert" className="max-w-prose">
          {p.error}
        </Alert>
      )}
      {duplicates.map((d) => (
        <Alert
          key={`${d.sheet}-${d.month}`}
          tone="danger"
          role="alert"
          className="max-w-prose"
        >
          {t("expenses.import.duplicateMonth", {
            sheet: d.sheet,
            month: monthName(d.month),
          })}
        </Alert>
      ))}
      <Select
        label={t("expenses.import.year")}
        className="max-w-xs"
        value={String(p.year)}
        onChange={(e) => p.onYear(Number(e.target.value))}
        options={p.years.map((y) => ({ value: String(y), label: String(y) }))}
      />
      <fieldset className="grid grid-cols-1 gap-x-6 sm:grid-cols-2 xl:grid-cols-3">
        <legend className="mb-1 text-sm font-medium text-text">
          {t("expenses.import.months")}
        </legend>
        {Array.from({ length: 12 }, (_, i) => i + 1).map((m) => {
          const live = p.yearData?.months[m - 1]?.transaction_count ?? 0;
          const noteId = `live-${m}`;
          return (
            <label
              key={m}
              className="flex min-h-11 cursor-pointer items-start gap-3 py-2 text-sm text-text has-[:disabled]:cursor-not-allowed"
            >
              <input
                type="checkbox"
                className="mt-0.5"
                checked={p.checked(m)}
                disabled={p.isFuture(m)}
                aria-describedby={live > 0 ? noteId : undefined}
                onChange={(e) => p.onToggle(m, e.target.checked)}
              />
              <span className="flex flex-col gap-0.5">
                <span
                  className={p.isFuture(m) ? "text-text-muted" : "font-medium"}
                >
                  {monthName(m)}
                </span>
                {categoriesQuery.isSuccess && flows[m] !== undefined && (
                  <span className="tabular-nums">
                    {t("expenses.import.spent", {
                      amount: formatMoney(flows[m].spent, currency, locale),
                    })}
                    {sign(flows[m].income) !== 0 && (
                      <span className="text-text-muted">
                        {" · "}
                        {t("expenses.import.incomeAmount", {
                          amount: formatMoney(
                            flows[m].income,
                            currency,
                            locale,
                          ),
                        })}
                      </span>
                    )}
                  </span>
                )}
                {/* Muted while unticked; a warning once the month is set to be imported. */}
                {live > 0 && (
                  <span
                    id={noteId}
                    className={`text-xs ${p.checked(m) ? "text-warning" : "text-text-muted"}`}
                  >
                    {t("expenses.import.live", { count: live })}
                  </span>
                )}
              </span>
            </label>
          );
        })}
      </fieldset>
      {conflicts(p.preview, p.choices).map((c) => {
        const name =
          categories.find((x) => x.id === c.categoryId)?.name ?? c.categoryId;
        return (
          <fieldset key={c.categoryId} className="flex flex-col">
            <legend className="mb-1 max-w-prose text-sm font-medium text-text">
              {t("expenses.import.conflict", { category: name })}
            </legend>
            {c.sheets.map((sheet) => (
              <label key={sheet} className={OPTION_ROW}>
                <input
                  type="radio"
                  name={`conflict-${c.categoryId}`}
                  checked={p.conflictChoice[c.categoryId] === sheet}
                  onChange={() => p.onConflict(c.categoryId, sheet)}
                />
                {sheet}
              </label>
            ))}
          </fieldset>
        );
      })}
    </div>
  );
}
