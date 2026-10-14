import { useState } from "react";
import { useTranslation } from "react-i18next";
import { errorMessage } from "@/shared/api/errorMessage";
import { useLocale } from "@/features/household/useLocale";
import { displayLocale } from "@/shared/format";
import { Alert } from "@/shared/ui/Alert";
import { Button } from "@/shared/ui/Button";
import { SectionHeader } from "@/shared/ui/Card";
import { Stepper } from "@/shared/ui/Stepper";
import { useToast } from "@/shared/ui/Toast";
import { useYear, type ImportPreview } from "../api";
import { GridStep } from "./GridStep";
import { MatchStep } from "./MatchStep";
import { MonthsStep } from "./MonthsStep";
import { UploadStep } from "./UploadStep";
import {
  MAX_IMPORT_BYTES,
  asksToChooseAgain,
  importErrorMessage,
  tooLargeMessage,
} from "./uploadErrors";
import { useImportMutations } from "./useImportMutations";
import {
  duplicateMonths,
  pendingConflicts,
  includedSheets,
  initialChoices,
  lineIncluded,
  monthTotals,
  sheetChoice,
  toImportIn,
  undecided,
  unsetColumns,
  type Choices,
} from "./wizardState";

const STEPS = ["upload", "grid", "match", "months"] as const;

export function ImportWizard({ onClose }: { onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const vocab = displayLocale(i18n.language, useLocale());
  const toast = useToast();
  const { preview: runPreview, commit } = useImportMutations();
  const now = new Date();
  const thisYear = now.getFullYear();
  const thisMonth = now.getMonth() + 1;

  const [step, setStep] = useState(0);
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [choices, setChoices] = useState<Choices>({});
  const [orientations, setOrientations] = useState<
    Record<string, "columns" | "rows">
  >({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Bumped after a failed or refused file: a fresh input, so the same file can be chosen again
  // (the browser fires no change for an unchanged file input).
  const [inputKey, setInputKey] = useState(0);
  // Set with each fresh input; the upload step focuses it once and clears this, so a later
  // Back to the upload step leaves focus where the person put it.
  const [refocus, setRefocus] = useState(false);
  const freshInput = () => {
    setInputKey((k) => k + 1);
    setRefocus(true);
  };
  const [year, setYear] = useState(thisYear);
  const [touched, setTouched] = useState<Record<number, boolean>>({});
  const [conflictChoice, setConflictChoice] = useState<Record<string, string>>(
    {},
  );
  const yearData = useYear(year).data;

  const totals = preview ? monthTotals(preview, choices, conflictChoice) : {};
  const isFuture = (m: number) =>
    year > thisYear || (year === thisYear && m > thisMonth);
  // Bank transactions stored for a month: importing it deletes them.
  const stored = (m: number) => yearData?.months[m - 1]?.transaction_count ?? 0;
  const live = (m: number) => stored(m) > 0;
  const checked = (m: number) =>
    touched[m] ?? (m in totals && !isFuture(m) && !live(m));
  const months = Array.from({ length: 12 }, (_, i) => i + 1).filter(
    (m) => checked(m) && !isFuture(m),
  );
  const duplicates = preview ? duplicateMonths(preview, choices) : [];
  const doomed = months.filter(live);
  const deleting = doomed.reduce((n, m) => n + stored(m), 0);
  const monthList = new Intl.ListFormat(vocab, {
    style: "long",
    type: "conjunction",
  }).format(
    doomed.map((m) =>
      new Intl.DateTimeFormat(vocab, { month: "long", timeZone: "UTC" }).format(
        new Date(Date.UTC(2000, m - 1, 1)),
      ),
    ),
  );
  const unresolved = preview
    ? pendingConflicts(preview, choices, conflictChoice)
    : [];

  async function load(
    f: File,
    opts: Parameters<typeof runPreview>[1],
    keep?: string,
  ) {
    setBusy(true);
    setError(null);
    try {
      const next = await runPreview(f, opts);
      setPreview(next);
      setChoices((prev) => {
        const fresh = initialChoices(next);
        if (!keep) return fresh;
        // Re-reading one sheet resets only that sheet; the others keep the user's choices.
        return Object.fromEntries(
          next.sheets.map((s) => [
            s.name,
            s.name === keep || !prev[s.name]
              ? sheetChoice(fresh, s.name)
              : sheetChoice(prev, s.name),
          ]),
        );
      });
      return next;
    } catch (e) {
      setError(importErrorMessage(e, t, vocab));
      if (!keep || asksToChooseAgain(e)) {
        // The whole file failed (also a decimal re-read on Check the grid, which would otherwise
        // be left blank), or the message asks to choose the file again: back to the upload step,
        // where the message and a fresh input appear. Other orientation errors stay on the grid.
        setFile(null);
        setPreview(null);
        setStep(0);
        freshInput();
      }
    } finally {
      setBusy(false);
    }
  }

  async function onFile(f: File) {
    if (f.size > MAX_IMPORT_BYTES) {
      setFile(null);
      setPreview(null);
      setError(tooLargeMessage(t, vocab, f.size));
      freshInput();
      return;
    }
    setFile(f);
    setOrientations({});
    setConflictChoice({});
    setTouched({});
    await load(f, {});
  }

  function patchSheet(
    name: string,
    patch: (c: Choices[string]) => Choices[string],
  ) {
    setChoices((prev) => ({ ...prev, [name]: patch(sheetChoice(prev, name)) }));
  }

  const nextDisabled =
    busy ||
    commit.isPending ||
    (step === 0 &&
      (!preview || includedSheets(preview, choices).length === 0)) ||
    (step === 1 &&
      (duplicates.length > 0 ||
        (!!preview &&
          !includedSheets(preview, choices).some((s) =>
            s.lines.some((l) =>
              lineIncluded(sheetChoice(choices, s.name), l.label),
            ),
          )) ||
        (!!preview &&
          includedSheets(preview, choices).some(
            (s) => unsetColumns(s, sheetChoice(choices, s.name)).length > 0,
          )))) ||
    (step === 2 && !!preview && undecided(preview, choices).length > 0) ||
    (step === 3 &&
      (months.length === 0 || unresolved.length > 0 || duplicates.length > 0));

  async function onNext() {
    if (step < 3) {
      setError(null);
      setStep(step + 1);
      return;
    }
    if (!preview || !file) return;
    setError(null);
    try {
      const out = await commit.mutateAsync(
        toImportIn(preview, choices, {
          fileName: file.name,
          year,
          months,
          conflictChoice,
        }),
      );
      toast.push({
        kind: "success",
        message: out.deleted
          ? t("expenses.import.doneDeleted", {
              count: out.deleted,
              months: out.months.length,
              file: file.name,
            })
          : t("expenses.import.done", {
              count: out.months.length,
              file: file.name,
            }),
      });
      onClose();
    } catch (e) {
      setError(errorMessage(e, t));
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <SectionHeader
        title={t("expenses.import.title")}
        // The stepper is hidden on a phone; this line carries the progress there instead.
        description={
          <span className="sm:hidden">
            {t("common.stepOf", {
              current: step + 1,
              total: STEPS.length,
              step: t(`expenses.import.steps.${STEPS[step]}`),
            })}
          </span>
        }
      />
      <Stepper
        label={t("expenses.import.stepsLabel")}
        steps={STEPS.map((key, i) => ({
          key,
          label: t(`expenses.import.steps.${key}`),
          state: i < step ? "done" : i === step ? "current" : "todo",
        }))}
      />
      {step === 0 && (
        <UploadStep
          inputKey={inputKey}
          refocus={refocus}
          onRefocused={() => setRefocus(false)}
          preview={preview}
          choices={choices}
          busy={busy}
          error={error}
          onFile={(f) => void onFile(f)}
          onToggleSheet={(name, include) =>
            patchSheet(name, (c) => ({ ...c, include }))
          }
        />
      )}
      {step === 1 && preview && (
        <GridStep
          preview={preview}
          choices={choices}
          busy={busy}
          error={error}
          onDecimal={(d) =>
            file && void load(file, { decimal: d, orientations })
          }
          onOrientation={(sheet, o) => {
            if (!file) return;
            const next = { ...orientations, [sheet]: o };
            setOrientations(next);
            void load(
              file,
              { decimal: preview.decimal_separator, orientations: next },
              sheet,
            );
          }}
          onMonths={(sheet, picked) =>
            patchSheet(sheet, (c) => ({
              ...c,
              monthOverrides: { ...c.monthOverrides, ...picked },
            }))
          }
          onLines={(sheet, changes) =>
            patchSheet(sheet, (c) => ({
              ...c,
              mapping: { ...c.mapping, ...changes },
            }))
          }
        />
      )}
      {step === 2 && preview && (
        <MatchStep
          preview={preview}
          choices={choices}
          onChange={(sheet, label, value) =>
            patchSheet(sheet, (c) => ({
              ...c,
              mapping: { ...c.mapping, [label]: value },
            }))
          }
        />
      )}
      {step === 3 && preview && (
        <MonthsStep
          preview={preview}
          choices={choices}
          year={year}
          years={[thisYear, thisYear - 1, thisYear - 2]}
          yearData={yearData}
          checked={checked}
          isFuture={isFuture}
          conflictChoice={conflictChoice}
          error={error}
          onYear={(y) => {
            setYear(y);
            setTouched({});
          }}
          onToggle={(m, on) => setTouched((prev) => ({ ...prev, [m]: on }))}
          onConflict={(id, sheet) =>
            setConflictChoice((prev) => ({ ...prev, [id]: sheet }))
          }
        />
      )}
      {/* What the Import deletes, said where it is clicked; static, so each tick does not
          re-announce it. */}
      {step === 3 && deleting > 0 && (
        <Alert tone="warning" className="max-w-prose">
          {t("expenses.import.deleteWarning", {
            count: deleting,
            months: monthList,
          })}
        </Alert>
      )}
      {/* Back on the left, the one primary action on the right. */}
      <div className="flex justify-between gap-3 border-t border-border pt-4">
        <Button
          variant="secondary"
          onClick={() => {
            setError(null);
            if (step === 0) onClose();
            else setStep(step - 1);
          }}
        >
          {step === 0 ? t("common.cancel") : t("expenses.import.back")}
        </Button>
        <Button
          variant={step === 3 && deleting > 0 ? "danger" : "primary"}
          disabled={nextDisabled}
          loading={commit.isPending}
          onClick={() => void onNext()}
        >
          {step < 3
            ? t("expenses.import.next")
            : deleting > 0
              ? t("expenses.import.importAndDelete", { count: deleting })
              : t("expenses.import.import")}
        </Button>
      </div>
    </div>
  );
}
