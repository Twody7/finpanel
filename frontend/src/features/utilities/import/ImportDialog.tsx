import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { DialogActions } from "@/features/accounts/DialogActions";
import { useYear } from "@/features/expenses/api";
import { UploadStep } from "@/features/expenses/import/UploadStep";
import {
  MAX_IMPORT_BYTES,
  asksToChooseAgain,
  importErrorMessage,
  tooLargeMessage,
} from "@/features/expenses/import/uploadErrors";
import type { PreviewOptions } from "@/features/expenses/import/useImportMutations";
import { useLocale } from "@/features/household/useLocale";
import { Segmented } from "@/features/networth/Segmented";
import { errorMessage } from "@/shared/api/errorMessage";
import { displayLocale } from "@/shared/format";
import { Alert } from "@/shared/ui/Alert";
import { Button } from "@/shared/ui/Button";
import { ConfirmDialog } from "@/shared/ui/ConfirmDialog";
import { Dialog } from "@/shared/ui/Dialog";
import { Stepper } from "@/shared/ui/Stepper";
import { useToast } from "@/shared/ui/Toast";
import { useImportCommit, useImportPreview, useUtilities } from "../api";
import {
  chooseSheet,
  EMPTY_CHOICES,
  gate,
  problems,
  setRole,
  toCommit,
  turnSheet,
  utilityChoice,
  type Choices,
  type ImportIn,
  type ImportOut,
  type Preview,
  type UtilityChoice,
} from "./importState";
import { ReviewStep } from "./ReviewStep";
import { SheetsStep, ToFinish } from "./SheetsStep";

const STEPS = ["upload", "sheets", "review"] as const;
const FALLBACK_CURRENCY = "EUR";

/**
 * Import a year's workbook (UX §9): Upload (the file and the year it holds) · Sheets (each
 * utility's sheet, its Used and Paid rows, the sheet's months) · Review (what would change,
 * from a dry run). Built from Expenses' import pieces. Nothing is written before Import, and
 * nothing is ever deleted. Mounted only while open; once a file is read, closing asks first.
 */
export function ImportDialog({
  onClose,
  onDone,
}: {
  onClose: () => void;
  /** After an import: the year it held, and the utilities it wrote to, in the utilities' order. */
  onDone: (year: number, categoryIds: string[]) => void;
}) {
  const { t, i18n } = useTranslation();
  const vocab = displayLocale(i18n.language, useLocale());
  const toast = useToast();
  const previewer = useImportPreview();
  const commit = useImportCommit();
  const today = new Date();
  const thisYear = today.getFullYear();

  const [step, setStep] = useState(0);
  const [year, setYear] = useState(thisYear);
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [choices, setChoices] = useState<Choices>(EMPTY_CHOICES);
  const [orientations, setOrientations] = useState<
    Record<string, "columns" | "rows">
  >({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [review, setReview] = useState<ImportOut | null>(null);
  // The dry run's request: Import sends exactly it, so what is written is what Review showed,
  // whatever has refetched since.
  const [reviewed, setReviewed] = useState<ImportIn | null>(null);
  const [commitError, setCommitError] = useState<string | null>(null);
  const [leaving, setLeaving] = useState(false);
  // Bumped after a refused or failed file: a fresh input, so the same file can be chosen
  // again (the browser fires no change for an unchanged file input), focused once.
  const [inputKey, setInputKey] = useState(0);
  const [refocus, setRefocus] = useState(false);
  const freshInput = () => {
    setInputKey((k) => k + 1);
    setRefocus(true);
  };
  const titleRef = useRef<HTMLHeadingElement>(null);
  // The utilities' groups' ids, for the footer's "To finish" links (no colons: they go in a
  // URL fragment).
  const idPrefix = `import${useId().replace(/:/g, "")}`;
  const fileRef = useRef<HTMLInputElement>(null);

  // The utilities to choose from (they refetch on focus: a unit added in another tab clears
  // its alert), and the months Expenses covers in the year the file holds.
  // The server's own year: the browser's can be a year ahead on 1 January.
  const utilitiesQuery = useUtilities(undefined);
  const utilities = useMemo(
    () => utilitiesQuery.data?.utilities ?? [],
    [utilitiesQuery.data],
  );
  const currency = utilitiesQuery.data?.currency ?? FALLBACK_CURRENCY;
  const expensesYear = useYear(year).data;
  const covered = useMemo(
    () =>
      new Set(
        (expensesYear?.months ?? [])
          .filter((m) => m.source !== "empty")
          .map((m) => m.month),
      ),
    [expensesYear],
  );

  // Each step after the first opens on the title (Back too: the button pressed is gone).
  const firstStep = useRef(true);
  useEffect(() => {
    if (firstStep.current) {
      firstStep.current = false;
      return;
    }
    titleRef.current?.focus();
  }, [step]);

  async function load(f: File, opts: PreviewOptions, turned?: string) {
    setBusy(true);
    setError(null);
    try {
      const next = await previewer.mutateAsync({ file: f, ...opts });
      setPreview(next);
      // A turned sheet has new rows and columns: its months and the rows of every utility on
      // it start again. A re-read for the decimal mark keeps everything.
      if (turned) setChoices((prev) => turnSheet(prev, turned));
    } catch (e) {
      setError(importErrorMessage(e, t, vocab));
      if (!turned || asksToChooseAgain(e)) {
        // The whole file failed, or the message asks to choose it again: back to the upload
        // step, where the message and a fresh input appear.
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
    setReview(null);
    setReviewed(null);
    setCommitError(null);
    if (f.size > MAX_IMPORT_BYTES) {
      setFile(null);
      setPreview(null);
      setError(tooLargeMessage(t, vocab, f.size));
      freshInput();
      return;
    }
    setFile(f);
    setOrientations({});
    setChoices(EMPTY_CHOICES);
    await load(f, {});
  }

  const patchUtility = (
    p: Preview,
    categoryId: string,
    patch: (c: UtilityChoice) => UtilityChoice,
  ) =>
    setChoices((prev) => ({
      ...prev,
      utilities: {
        ...prev.utilities,
        [categoryId]: patch(utilityChoice(p, prev, categoryId)),
      },
    }));

  const found = preview
    ? problems(preview, choices, utilities, year, today)
    : [];
  const gated = preview
    ? gate(preview, choices, utilities, found)
    : { pending: [], anySheet: false };
  const sheetsReady = gated.anySheet && gated.pending.length === 0;

  const nextDisabled =
    busy ||
    commit.isPending ||
    (step === 0 && !preview) ||
    (step === 1 && !sheetsReady) ||
    (step === 2 && (!review || review.changes.length === 0));

  async function onNext() {
    setCommitError(null);
    if (step === 0) {
      setStep(1);
      return;
    }
    if (!preview || !file) return;
    try {
      if (step === 1) {
        const dryRun: ImportIn = {
          file_name: file.name,
          year,
          sheets: toCommit(preview, choices, utilities),
          dry_run: true,
        };
        // Nothing with a value to write is nothing new; the API isn't asked.
        setReview(
          dryRun.sheets.length
            ? await commit.mutateAsync(dryRun)
            : { year, written: 0, changes: [] },
        );
        setReviewed(dryRun);
        setStep(2);
        return;
      }
      if (!reviewed) return;
      const sent: ImportIn = { ...reviewed, dry_run: false };
      const out = await commit.mutateAsync(sent);
      const written = new Set(out.changes.map((c) => c.category_id));
      const ids = sent.sheets
        .map((s) => s.category_id)
        .filter((id) => written.has(id));
      toast.push({
        kind: "success",
        message: t("utilities.import.done", {
          count: ids.length,
          months: t("utilities.import.monthCount", {
            count: new Set(out.changes.map((c) => c.month)).size,
          }),
          file: sent.file_name,
        }),
      });
      onDone(
        sent.year,
        ids.length ? ids : sent.sheets.map((s) => s.category_id),
      );
    } catch (e) {
      setCommitError(errorMessage(e, t));
    }
  }

  /** ✕ and Escape: once a file is read, what was chosen is lost, so ask first. */
  function requestClose() {
    if (commit.isPending) return;
    if (preview) setLeaving(true);
    else onClose();
  }

  return (
    <>
      <Dialog
        open
        size="lg"
        title={t("utilities.import.title")}
        titleRef={titleRef}
        initialFocus={fileRef}
        guardClose
        closeDisabled={commit.isPending}
        onClose={requestClose}
      >
        {/* The stepper is hidden on a phone; this line carries the progress there. */}
        <p className="-mt-3 text-sm text-text-muted sm:hidden">
          {t("common.stepOf", {
            current: step + 1,
            total: STEPS.length,
            step: t(`utilities.import.steps.${STEPS[step]}`),
          })}
        </p>
        <Stepper
          label={t("utilities.import.stepsLabel")}
          steps={STEPS.map((key, i) => ({
            key,
            label: t(`utilities.import.steps.${key}`),
            state: i < step ? "done" : i === step ? "current" : "todo",
          }))}
        />
        {step === 0 && (
          <UploadStep
            inputKey={inputKey}
            refocus={refocus}
            onRefocused={() => setRefocus(false)}
            inputRef={fileRef}
            busy={busy}
            error={error}
            onFile={(f) => void onFile(f)}
          >
            <div className="max-w-xs">
              <Segmented
                label={t("utilities.import.year")}
                hint={t("utilities.import.yearHint")}
                options={[thisYear, thisYear - 1].map((y) => ({
                  value: String(y),
                  label: String(y),
                }))}
                value={String(year)}
                onChange={(y) => setYear(Number(y))}
              />
            </div>
          </UploadStep>
        )}
        {step === 1 && preview && (
          <SheetsStep
            preview={preview}
            choices={choices}
            utilities={utilities}
            problems={found}
            busy={busy}
            error={error}
            fileName={file?.name ?? ""}
            idPrefix={idPrefix}
            onDecimal={(d) =>
              file && void load(file, { decimal: d, orientations })
            }
            onOrientation={(sheet, o) => {
              if (!file) return;
              const next = { ...orientations, [sheet]: o };
              setOrientations(next);
              void load(
                file,
                {
                  decimal: preview.decimal_separator as "," | ".",
                  orientations: next,
                },
                sheet,
              );
            }}
            onSheet={(categoryId, sheet) =>
              setChoices((prev) => chooseSheet(prev, categoryId, sheet))
            }
            onRole={(categoryId, label, role) =>
              patchUtility(preview, categoryId, (c) => setRole(c, label, role))
            }
            onMonths={(sheet, months) =>
              setChoices((prev) => ({
                ...prev,
                months: {
                  ...prev.months,
                  [sheet]: { ...prev.months[sheet], ...months },
                },
              }))
            }
          />
        )}
        {step === 2 && review && reviewed && (
          <ReviewStep
            review={review}
            utilities={utilities}
            order={reviewed.sheets.map((s) => s.category_id)}
            // A CSV has one source: nothing to say where each figure came from.
            sources={
              preview?.kind === "csv"
                ? undefined
                : Object.fromEntries(
                    reviewed.sheets.map((s) => [s.category_id, s.sheet]),
                  )
            }
            covered={covered}
            currency={currency}
          />
        )}
        {/* Back on the left, the one primary action on the right. */}
        <DialogActions
          inset="lg"
          lead={
            <>
              {commitError && (
                <Alert tone="danger" role="alert" className="max-w-prose">
                  {commitError}
                </Alert>
              )}
              {/* Next can be held by something far down the step: say what, by the button. */}
              {step === 1 && preview && !sheetsReady && !busy && (
                <ToFinish
                  preview={preview}
                  choices={choices}
                  utilities={utilities}
                  pending={gated.pending}
                  idPrefix={idPrefix}
                />
              )}
            </>
          }
        >
          <Button
            variant="secondary"
            className="mr-auto"
            disabled={commit.isPending}
            onClick={() => {
              setCommitError(null);
              if (step === 0) onClose();
              else {
                if (step === 2) {
                  setReview(null);
                  setReviewed(null);
                }
                setError(null);
                setStep(step - 1);
              }
            }}
          >
            {step === 0 ? t("common.cancel") : t("common.back")}
          </Button>
          <Button
            disabled={nextDisabled}
            loading={commit.isPending || (step === 0 && busy)}
            onClick={() => void onNext()}
          >
            {step < 2
              ? t("expenses.import.next")
              : t("utilities.import.submit")}
          </Button>
        </DialogActions>
      </Dialog>
      {/* Beside the import, never inside it: a nested dialog's close would reach its handler. */}
      <ConfirmDialog
        open={leaving}
        title={t("utilities.import.leaveTitle")}
        body={t("utilities.import.leaveBody")}
        confirmLabel={t("utilities.import.leave")}
        cancelLabel={t("utilities.import.stay")}
        onConfirm={() => {
          setLeaving(false);
          onClose();
        }}
        onCancel={() => setLeaving(false)}
      />
    </>
  );
}
