import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useLocale } from "@/features/household/useLocale";
import {
  CellAlerts,
  DecimalField,
  importedMonths,
  OrientationField,
  SheetGrid,
  useShortMonth,
} from "@/features/expenses/import/GridStep";
import { unsetColumns } from "@/features/expenses/import/wizardState";
import { displayLocale } from "@/shared/format";
import { Alert } from "@/shared/ui/Alert";
import { Select } from "@/shared/ui/Select";
import type { UtilityOut } from "../api";
import {
  roleOf,
  rowIncluded,
  rowWith,
  SKIP_SHEET,
  sheetChoice,
  type Choices,
  type Preview,
  type Problem,
  type Role,
} from "./importState";

type Props = {
  preview: Preview;
  choices: Choices;
  utilities: UtilityOut[];
  problems: Problem[];
  busy: boolean;
  error: string | null;
  onDecimal: (d: "," | ".") => void;
  onOrientation: (sheet: string, o: "columns" | "rows") => void;
  onUtility: (sheet: string, categoryId: string) => void;
  onRole: (sheet: string, label: string, role: Role) => void;
  /** Months for columns, by column index; null is Skip. */
  onMonths: (sheet: string, months: Record<number, number | null>) => void;
};

/**
 * One section per sheet (UX §9.3): the utility it holds (or Skip), its layout, and the sheet
 * as read, where each row takes a role (Used or Paid, never guessed from its words) and each
 * column a month, as in Expenses' "Check the grid".
 */
export function SheetsStep({
  preview,
  choices,
  utilities,
  problems,
  busy,
  error,
  onDecimal,
  onOrientation,
  onUtility,
  onRole,
  onMonths,
}: Props) {
  const { t, i18n } = useTranslation();
  const vocab = displayLocale(i18n.language, useLocale());
  const shortMonth = useShortMonth();
  const [announced, setAnnounced] = useState("");
  const roleLabel = (r: Role) =>
    t(
      r === "used"
        ? "utilities.import.roleUsed"
        : r === "paid"
          ? "utilities.import.rolePaid"
          : "utilities.import.roleNone",
    );
  const nameOf = (id: string) =>
    utilities.find((u) => u.category_id === id)?.name ?? "";
  const longMonths = (months: number[]) =>
    new Intl.ListFormat(vocab, { style: "long", type: "conjunction" }).format(
      months.map((m) =>
        new Intl.DateTimeFormat(vocab, {
          month: "long",
          timeZone: "UTC",
        }).format(new Date(Date.UTC(2000, m - 1, 1))),
      ),
    );

  const alertFor = (p: Problem) => {
    switch (p.kind) {
      case "noRow":
        return t("utilities.import.noRow");
      case "twice":
        return t("utilities.import.twice", {
          name: nameOf(p.categoryId),
          sheet: p.other,
        });
      case "noUnit":
        return t("utilities.import.noUnit", { name: nameOf(p.categoryId) });
      case "negative":
        return t("utilities.import.negative", { cells: p.cells.join(", ") });
      case "future":
        return t("utilities.import.future", {
          count: p.months.length,
          months: longMonths(p.months),
        });
      case "duplicate":
        return t("expenses.import.duplicateMonth", {
          sheet: p.sheet,
          month: shortMonth(p.month),
        });
    }
  };

  return (
    <div className="flex flex-col gap-6">
      {error && (
        <Alert tone="danger" role="alert" className="max-w-prose">
          {error}
        </Alert>
      )}
      {preview.kind === "csv" && (
        <DecimalField
          value={preview.decimal_separator}
          disabled={busy}
          onChange={onDecimal}
        />
      )}
      <div role="status" aria-live="polite" className="sr-only">
        {announced}
      </div>
      <div className="flex flex-col divide-y divide-border">
        {preview.sheets.map((s) => {
          const choice = sheetChoice(choices, s.name);
          const skipped = choice.categoryId === SKIP_SHEET;
          const included = rowIncluded(choice);
          const unset = skipped ? [] : unsetColumns(s, choice, included);
          return (
            <section
              key={s.name}
              className="flex flex-col gap-4 py-6 first:pt-0 last:pb-0"
            >
              {preview.sheets.length > 1 && (
                <h3 className="text-base font-semibold text-text">{s.name}</h3>
              )}
              <Select
                label={t("utilities.import.utility")}
                className="max-w-xs"
                value={choice.categoryId}
                aria-invalid={choice.categoryId === "" || undefined}
                onChange={(e) => onUtility(s.name, e.target.value)}
                options={[
                  ...(choice.categoryId === ""
                    ? [{ value: "", label: t("utilities.import.choose") }]
                    : []),
                  ...utilities.map((u) => ({
                    value: u.category_id,
                    label: `${u.emoji} ${u.name}`,
                  })),
                  { value: SKIP_SHEET, label: t("utilities.import.skipSheet") },
                ]}
              />
              {/* A skipped sheet is its heading and its select, nothing more. */}
              {!skipped && (
                <>
                  <OrientationField
                    sheet={s}
                    disabled={busy}
                    onChange={(o) => onOrientation(s.name, o)}
                  />
                  {problems
                    .filter((p) => p.sheet === s.name)
                    .map((p) => (
                      <Alert
                        key={
                          p.kind === "duplicate"
                            ? `duplicate-${p.month}`
                            : p.kind
                        }
                        tone={p.tone}
                        className="max-w-prose"
                        action={
                          p.kind === "noUnit" ? (
                            // A new tab, so the import isn't lost; the utilities refetch on
                            // focus, and the alert clears by itself.
                            <a
                              href={`/admin/categories?category=${encodeURIComponent(p.categoryId)}`}
                              target="_blank"
                              rel="noopener"
                              className="link"
                            >
                              {t("utilities.import.addUnit")}
                              <span className="sr-only">
                                {" "}
                                {t("common.newTab")}
                              </span>
                            </a>
                          ) : undefined
                        }
                      >
                        {alertFor(p)}
                      </Alert>
                    ))}
                  <CellAlerts sheet={s} />
                  {unset.length > 0 && (
                    <Alert tone="warning" className="max-w-prose">
                      {t("expenses.import.chooseMonths", {
                        count: unset.length,
                      })}
                    </Alert>
                  )}
                  <SheetGrid
                    sheet={s}
                    choice={choice}
                    included={included}
                    onMonths={(months) => onMonths(s.name, months)}
                    onAnnounce={setAnnounced}
                    corner={
                      <span className="sr-only">
                        {t("utilities.import.rowColumn")}
                      </span>
                    }
                    rowControl={(l) => (
                      <Select
                        hideLabel
                        label={t("utilities.import.rowAs", { label: l.label })}
                        className="min-w-28"
                        value={roleOf(choice, l.label)}
                        onChange={(e) => {
                          const role = e.target.value as Role;
                          onRole(s.name, l.label, role);
                          setAnnounced(
                            t("utilities.import.roleSet", {
                              label: l.label,
                              role: roleLabel(role),
                            }),
                          );
                        }}
                        options={(["none", "used", "paid"] as const).map(
                          (r) => ({ value: r, label: roleLabel(r) }),
                        )}
                      />
                    )}
                  />
                  <p className="text-sm text-text-muted">
                    {t("utilities.import.summary", {
                      used:
                        rowWith(choice, "used") ?? t("utilities.import.none"),
                      paid:
                        rowWith(choice, "paid") ?? t("utilities.import.none"),
                      count: importedMonths(s, choice),
                    })}
                  </p>
                </>
              )}
            </section>
          );
        })}
      </div>
    </div>
  );
}
