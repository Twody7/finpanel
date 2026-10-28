import { useId, type Ref, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import type { Account } from "@/features/accounts/useAccounts";
import type { Child } from "@/features/children/api";
import { FILE_INPUT } from "@/features/expenses/import/UploadStep";
import { CURRENCIES, currencyLabel } from "@/shared/currencies";
import { Alert } from "@/shared/ui/Alert";
import { Spinner } from "@/shared/ui/Button";
import { FieldError } from "@/shared/ui/field";
import { Input } from "@/shared/ui/Input";
import { Select } from "@/shared/ui/Select";
import type { Broker } from "./api";
import { ImportGuide } from "./guide/ImportGuide";

/** The account select's value for "New account". */
export const NEW_ACCOUNT = "new";

export type FileField = "xtb" | "portfolio" | "transactions";

/** Screen 1's choices: kept across Back from the review. */
export type Source = {
  broker: Broker | null;
  /** An account id, NEW_ACCOUNT, or "" before a choice. */
  account: string;
  newName: string;
  newCurrency: string;
  files: Partial<Record<FileField, File>>;
};

export type SourceErrors = Partial<
  Record<"broker" | "account" | "name" | FileField, string>
>;

/** The inputs each broker's export needs, in screen order. */
export const FILES: Record<Broker, FileField[]> = {
  xtb: ["xtb"],
  degiro: ["portfolio", "transactions"],
};

/** What each input takes. */
export const ACCEPT: Record<FileField, string[]> = {
  xtb: [".xlsx", ".zip"],
  portfolio: [".csv"],
  transactions: [".csv"],
};

const BROKERS: Broker[] = ["xtb", "degiro"];

/** A broker as a radio card: name and one fragment saying what it takes. */
const CARD =
  "flex min-w-[9rem] cursor-pointer items-start gap-3 rounded-md border border-border bg-surface px-3 py-2.5 transition-colors hover:border-input has-[:checked]:border-primary has-[:checked]:bg-primary-subtle has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-55";

/**
 * Screen 1 of the import: the broker, the account the lots go into (an existing cash at a
 * broker, or a new one the commit creates), and the export's file or files. Account and files
 * appear once a broker is chosen, below it; side by side once the dialog is 44rem wide.
 */
export function SourceStep({
  source,
  onChange,
  errors,
  accounts,
  children,
  baseCurrency,
  inputKeys,
  reading,
  failure,
  failureKey,
  brokerRef,
  accountRef,
  nameRef,
  fileRefs,
  onFile,
}: {
  source: Source;
  onChange: (patch: Partial<Source>) => void;
  errors: SourceErrors;
  /** The household's open cash at a broker, and any in a child's name. */
  accounts: Account[];
  children: Child[];
  baseCurrency: string;
  /** Bumped per input after a refused file: it is remounted empty. */
  inputKeys: Record<FileField, number>;
  reading: boolean;
  /** Why the last preview was refused, in the server's words. */
  failure: string | null;
  failureKey: number;
  brokerRef: Ref<HTMLInputElement>;
  accountRef: Ref<HTMLSelectElement>;
  nameRef: Ref<HTMLInputElement>;
  fileRefs: Record<FileField, RefObject<HTMLInputElement>>;
  onFile: (field: FileField, file: File | undefined) => void;
}) {
  const { t, i18n } = useTranslation();
  const ids = useId();
  const failureId = `${ids}-failure`;
  const option = (a: Account) => ({
    value: a.id,
    label: t("investments.form.accountOption", {
      name: a.display_name,
      currency: a.currency,
    }),
  });
  const household = accounts.filter((a) => !a.owner_child_id);
  const childGroups = children
    .map((c) => ({
      label: c.name,
      options: accounts.filter((a) => a.owner_child_id === c.id).map(option),
    }))
    .filter((g) => g.options.length > 0);
  const currencies = [
    ...new Set([baseCurrency, ...CURRENCIES, source.newCurrency]),
  ].map((c) => ({ value: c, label: currencyLabel(c, i18n.language) }));

  return (
    <fieldset disabled={reading} className="flex min-w-0 flex-col gap-5">
      <fieldset className="flex min-w-0 flex-col gap-2">
        <legend className="mb-2 text-sm font-medium text-text">
          {t("investments.import.broker")}
        </legend>
        <div className="grid grid-cols-2 gap-3">
          {BROKERS.map((b, i) => (
            <label key={b} className={CARD}>
              <input
                ref={i === 0 ? brokerRef : undefined}
                type="radio"
                name={`${ids}-broker`}
                value={b}
                checked={source.broker === b}
                aria-describedby={
                  errors.broker ? `${ids}-broker-err` : undefined
                }
                onChange={() => onChange({ broker: b })}
                className="mt-1"
              />
              <span className="flex min-w-0 flex-col">
                <span className="text-sm font-medium text-text">
                  {t(`investments.import.${b}`)}
                </span>
                <span className="text-xs text-text-muted">
                  {t(`investments.import.${b}Hint`)}
                </span>
              </span>
            </label>
          ))}
        </div>
        {errors.broker && (
          <FieldError id={`${ids}-broker-err`}>{errors.broker}</FieldError>
        )}
      </fieldset>

      {source.broker && (
        <div className="[container-type:inline-size]">
          <div className="grid gap-5 [@container(min-width:44rem)]:grid-cols-2">
            <div className="flex min-w-0 flex-col gap-4">
              <Select
                ref={accountRef}
                label={t("investments.import.account")}
                value={source.account}
                error={errors.account}
                onChange={(e) => onChange({ account: e.target.value })}
                // Grouped by owner only when children own some (A2); New account last.
                options={[
                  {
                    value: "",
                    label: t("investments.import.choose"),
                    disabled: true,
                  },
                  ...(childGroups.length ? [] : household.map(option)),
                ]}
                groups={[
                  ...(childGroups.length && household.length
                    ? [
                        {
                          label: t("investments.import.householdGroup"),
                          options: household.map(option),
                        },
                      ]
                    : []),
                  ...childGroups,
                  {
                    label: t("investments.import.newGroup"),
                    options: [
                      {
                        value: NEW_ACCOUNT,
                        label: t("investments.import.newAccount"),
                      },
                    ],
                  },
                ]}
              />
              {source.account === NEW_ACCOUNT && (
                <div className="flex flex-col gap-3">
                  <Input
                    ref={nameRef}
                    label={t("investments.import.newName")}
                    value={source.newName}
                    maxLength={120}
                    autoComplete="off"
                    error={errors.name}
                    onChange={(e) => onChange({ newName: e.target.value })}
                  />
                  <Select
                    label={t("investments.import.newCurrency")}
                    value={source.newCurrency}
                    onChange={(e) => onChange({ newCurrency: e.target.value })}
                    options={currencies}
                  />
                  <p className="text-xs text-text-muted">
                    {t("investments.import.newHint")}
                  </p>
                </div>
              )}
            </div>
            <div className="flex min-w-0 flex-col gap-4">
              {FILES[source.broker].map((field) => (
                <FileInput
                  key={`${field}-${inputKeys[field]}`}
                  inputRef={fileRefs[field]}
                  label={t(`investments.import.file.${field}`)}
                  accept={ACCEPT[field].join(",")}
                  error={errors[field]}
                  describedBy={failure ? failureId : undefined}
                  onFile={(f) => onFile(field, f)}
                />
              ))}
              {/* Always there, so the line is announced as it appears. */}
              <p
                role="status"
                className="flex items-center gap-2 text-sm text-text-muted empty:hidden"
              >
                {reading && (
                  <>
                    <Spinner />
                    {t("investments.import.reading")}
                  </>
                )}
              </p>
              {failure && !reading && (
                // Keyed, so the same refusal twice is a new live region, announced again.
                <Alert
                  key={failureKey}
                  id={failureId}
                  tone="danger"
                  role="alert"
                >
                  {failure}
                </Alert>
              )}
              <ImportGuide broker={source.broker} />
            </div>
          </div>
        </div>
      )}
    </fieldset>
  );
}

/** A file input drawn as a secondary button, with its label and its own error. */
function FileInput({
  inputRef,
  label,
  accept,
  error,
  describedBy,
  onFile,
}: {
  inputRef: RefObject<HTMLInputElement>;
  label: string;
  accept: string;
  error?: string;
  describedBy?: string;
  onFile: (file: File | undefined) => void;
}) {
  const id = useId();
  const errorId = `${id}-err`;
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-sm font-medium text-text">
        {label}
      </label>
      <input
        ref={inputRef}
        id={id}
        type="file"
        accept={accept}
        aria-invalid={!!error}
        aria-describedby={
          [error ? errorId : null, describedBy].filter(Boolean).join(" ") ||
          undefined
        }
        className={FILE_INPUT}
        onChange={(e) => onFile(e.target.files?.[0])}
      />
      {error && <FieldError id={errorId}>{error}</FieldError>}
    </div>
  );
}
