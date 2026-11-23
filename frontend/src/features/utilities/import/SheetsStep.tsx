import { useRef, useState, type FormEvent } from "react";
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
import { errorMessage } from "@/shared/api/errorMessage";
import { Alert } from "@/shared/ui/Alert";
import { Button } from "@/shared/ui/Button";
import { Input } from "@/shared/ui/Input";
import { Select } from "@/shared/ui/Select";
import { useSaveUnit, type UtilityOut } from "../api";
import {
  columnChoice,
  NOT_IN_FILE,
  roleOf,
  rowIncluded,
  rowWith,
  sheetOf,
  UNDECIDED,
  utilityChoice,
  type Choices,
  type Months,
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
  /** The file's name: a CSV's one grid is called by it ("CSV" means nothing to people). */
  fileName: string;
  /** Prefix of the groups' element ids, shared with the footer's "To finish" links. */
  idPrefix: string;
  onDecimal: (d: "," | ".") => void;
  onOrientation: (sheet: string, o: "columns" | "rows") => void;
  /** A utility's sheet: a sheet name, or NOT_IN_FILE. */
  onSheet: (categoryId: string, sheet: string) => void;
  onRole: (categoryId: string, label: string, role: Role) => void;
  /** Months for a sheet's columns, by column index; null is Skip. */
  onMonths: (sheet: string, months: Months) => void;
};

/** The element ids of a utility's group: its heading and its Sheet select. */
export const groupIds = (prefix: string, categoryId: string) => ({
  heading: `${prefix}-${categoryId}-heading`,
  sheet: `${prefix}-${categoryId}-sheet`,
});

/** "⚡ Power", for each utility named in copy. */
const named = (utilities: UtilityOut[], id: string) => {
  const u = utilities.find((x) => x.category_id === id);
  return u ? `${u.emoji} ${u.name}` : "";
};

/** The utilities on `sheet`, by category id, in their order. */
const usersOf = (
  preview: Preview,
  choices: Choices,
  utilities: UtilityOut[],
  sheet: string,
) =>
  utilities
    .filter(
      (u) => utilityChoice(preview, choices, u.category_id).sheet === sheet,
    )
    .map((u) => u.category_id);

/**
 * One group per utility (people look for "where is my Electricity?"): the sheet that holds it
 * (or Not in this file), and once one is chosen, its layout and the sheet as read, where each
 * row takes a role (Used or Paid, never guessed from its words) and each column a month, as in
 * Expenses' "Check the grid". A sheet no utility chooses is not imported and shows no grid.
 * Two utilities may share a sheet: each picks its own rows; layout and months are the sheet's.
 */
export function SheetsStep({
  preview,
  choices,
  utilities,
  problems,
  busy,
  error,
  fileName,
  idPrefix,
  onDecimal,
  onOrientation,
  onSheet,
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
  const sheetName = (name: string) =>
    preview.kind === "csv" ? fileName : name;
  const names = (ids: string[]) =>
    new Intl.ListFormat(vocab, { type: "conjunction" }).format(
      ids.map((id) => named(utilities, id)),
    );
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
      case "noUnit":
        return t("utilities.import.noUnit", {
          name: utilities.find((u) => u.category_id === p.categoryId)?.name,
        });
      case "negative":
        return t("utilities.import.negative", { cells: p.cells.join(", ") });
      case "future":
        return t("utilities.import.future", {
          count: p.months.length,
          months: longMonths(p.months),
        });
      case "sameRow":
        return t("utilities.import.sameRow", {
          row: p.row,
          name: names(p.others),
        });
      case "duplicate":
        return t("expenses.import.duplicateMonth", {
          sheet: sheetName(p.sheet),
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
      <p className="max-w-prose text-sm text-text-muted">
        {t("utilities.import.intro")}
      </p>
      <div role="status" aria-live="polite" className="sr-only">
        {announced}
      </div>
      <div className="flex flex-col divide-y divide-border">
        {utilities.map((u) => {
          const id = u.category_id;
          const ids = groupIds(idPrefix, id);
          const choice = utilityChoice(preview, choices, id);
          const undecided = choice.sheet === UNDECIDED;
          const s = sheetOf(preview, choice);
          const columns = s ? columnChoice(choices, s.name) : null;
          const included = rowIncluded(choice);
          const unset = s && columns ? unsetColumns(s, columns, included) : [];
          const sharing = s
            ? usersOf(preview, choices, utilities, s.name).filter(
                (o) => o !== id,
              )
            : [];
          return (
            <div
              key={id}
              role="group"
              aria-labelledby={ids.heading}
              className="flex flex-col gap-4 py-6 first:pt-0 last:pb-0"
            >
              <h3
                id={ids.heading}
                tabIndex={-1}
                className="text-base font-semibold text-text"
              >
                {u.emoji} {u.name}
              </h3>
              <Select
                id={ids.sheet}
                label={t("utilities.import.sheet")}
                className={`max-w-xs ${undecided ? "[&_select]:border-warning" : ""}`}
                value={choice.sheet}
                aria-invalid={undecided || undefined}
                onChange={(e) => onSheet(id, e.target.value)}
                options={[
                  ...(undecided
                    ? [
                        {
                          value: UNDECIDED,
                          label: t("utilities.import.chooseSheet"),
                        },
                      ]
                    : []),
                  ...preview.sheets.map((sheet) => {
                    const others = usersOf(
                      preview,
                      choices,
                      utilities,
                      sheet.name,
                    ).filter((o) => o !== id);
                    return {
                      value: sheet.name,
                      label: others.length
                        ? t("utilities.import.sheetUsedFor", {
                            sheet: sheetName(sheet.name),
                            names: names(others),
                          })
                        : sheetName(sheet.name),
                    };
                  }),
                  {
                    value: NOT_IN_FILE,
                    label: t("utilities.import.notInFile"),
                  },
                ]}
              />
              {sharing.length > 0 && (
                <p className="text-sm text-text-muted">
                  {t("utilities.import.shared", { names: names(sharing) })}
                </p>
              )}
              {/* Still to choose, or not in this file: the heading and the select only. */}
              {s && columns && (
                <>
                  <OrientationField
                    sheet={s}
                    disabled={busy}
                    onChange={(o) => onOrientation(s.name, o)}
                  />
                  {problems
                    .filter((p) => p.categoryId === id)
                    .map((p) => (
                      <Alert
                        key={
                          p.kind === "duplicate"
                            ? `duplicate-${p.month}`
                            : p.kind === "sameRow"
                              ? `sameRow-${p.row}`
                              : p.kind
                        }
                        tone={p.tone}
                        className="max-w-prose"
                      >
                        {p.kind === "noUnit" ? (
                          <>
                            <p id={`${ids.heading}-no-unit`}>{alertFor(p)}</p>
                            {/* Typed here, never in Admin: leaving the dialog loses nothing,
                                but a second tab looks like the setup was lost. */}
                            <UnitForm
                              categoryId={id}
                              name={u.name}
                              describedBy={`${ids.heading}-no-unit`}
                              onSaved={(unit) => {
                                const group = document
                                  .getElementById(ids.heading)
                                  ?.closest<HTMLElement>('[role="group"]');
                                const usedRow = [
                                  ...(group?.querySelectorAll("select") ?? []),
                                ].find((el) => el.value === "used");
                                (
                                  usedRow ??
                                  document.getElementById(ids.heading)
                                )?.focus();
                                setAnnounced(
                                  t("utilities.import.unitSaved", {
                                    name: u.name,
                                    unit,
                                  }),
                                );
                              }}
                            />
                          </>
                        ) : (
                          alertFor(p)
                        )}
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
                    choice={columns}
                    included={included}
                    label={t("utilities.import.sheetRegion", {
                      name: u.name,
                      sheet: sheetName(s.name),
                    })}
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
                          onRole(id, l.label, role);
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
                      count: importedMonths(s, columns),
                    })}
                  </p>
                </>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/**
 * The footer's line while Next is held (§4.3): "Choose a sheet for at least one utility", or
 * "To finish:" and a link per utility still to finish, which moves to its group (onto its
 * select while undecided, else its heading). No live region: it changes on every choice.
 */
export function ToFinish({
  preview,
  choices,
  utilities,
  pending,
  idPrefix,
}: {
  preview: Preview;
  choices: Choices;
  utilities: UtilityOut[];
  /** Category ids still to finish, in order. */
  pending: string[];
  idPrefix: string;
}) {
  const { t } = useTranslation();
  if (pending.length === 0)
    return (
      <p className="text-sm text-text-muted">{t("utilities.import.pickOne")}</p>
    );
  const go = (id: string) => {
    const ids = groupIds(idPrefix, id);
    document.getElementById(ids.heading)?.scrollIntoView({ block: "start" });
    const undecided = utilityChoice(preview, choices, id).sheet === UNDECIDED;
    document
      .getElementById(undecided ? ids.sheet : ids.heading)
      ?.focus({ preventScroll: true });
  };
  return (
    <p className="text-sm text-text-muted">
      {t("utilities.import.toFinish")}{" "}
      {pending.map((id, i) => (
        <span key={id}>
          {i > 0 && ", "}
          {/* A move to a place on this page: a link (an in-page anchor), not a button. */}
          <a
            href={`#${groupIds(idPrefix, id).heading}`}
            aria-label={t("utilities.import.goTo", {
              name: named(utilities, id),
            })}
            className="link inline-block py-1"
            onClick={(e) => {
              e.preventDefault();
              go(id);
            }}
          >
            {named(utilities, id)}
          </a>
        </span>
      ))}
    </p>
  );
}

/**
 * A unit for a utility that has none, saved to its category as Admin would. Enter saves; a
 * blank one can't be sent. A refusal says so here, keeping what was typed and the focus.
 */
function UnitForm({
  categoryId,
  name,
  describedBy,
  onSaved,
}: {
  categoryId: string;
  name: string;
  describedBy: string;
  onSaved: (unit: string) => void;
}) {
  const { t } = useTranslation();
  const save = useSaveUnit();
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const field = useRef<HTMLInputElement>(null);
  const unit = value.trim();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    // Enter here is this form's, never the dialog's Next.
    e.stopPropagation();
    if (!unit || save.isPending) return;
    setError(null);
    save.mutate(
      { id: categoryId, unit },
      {
        onSuccess: () => onSaved(unit),
        onError: (err) => {
          setError(errorMessage(err, t));
          field.current?.focus();
        },
      },
    );
  };
  return (
    <form onSubmit={submit} className="mt-1 flex flex-col gap-1">
      <div className="flex flex-wrap items-center gap-2">
        <Input
          ref={field}
          hideLabel
          label={t("utilities.import.unitFor", { name })}
          aria-describedby={describedBy}
          placeholder={t("categories.unitPlaceholder")}
          autoComplete="off"
          maxLength={16}
          value={value}
          readOnly={save.isPending}
          onChange={(e) => setValue(e.target.value)}
          className="min-w-32 flex-1 sm:max-w-40"
        />
        <Button
          type="submit"
          variant="secondary"
          size="sm"
          disabled={!unit}
          loading={save.isPending}
        >
          {t("utilities.import.saveUnit")}
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
    </form>
  );
}
