import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { DialogActions } from "@/features/accounts/DialogActions";
import { useAccounts, type Account } from "@/features/accounts/useAccounts";
import { useActiveChildren } from "@/features/children/api";
import { useHousehold } from "@/features/household/useHousehold";
import { useLocale } from "@/features/household/useLocale";
import { errorMessage } from "@/shared/api/errorMessage";
import { Alert } from "@/shared/ui/Alert";
import { Button } from "@/shared/ui/Button";
import { ConfirmDialog } from "@/shared/ui/ConfirmDialog";
import { Dialog } from "@/shared/ui/Dialog";
import {
  MAX_FILE_BYTES,
  previewErrorMessage,
  previewImport,
  tooLargeMessage,
  type Broker,
  type ImportFiles,
  type ImportPreview,
  type ImportResult as Result,
} from "./api";
import { ImportReview, type Destination } from "./ImportReview";
import { ImportResult } from "./ImportResult";
import {
  ACCEPT,
  FILES,
  NEW_ACCOUNT,
  SourceStep,
  type FileField,
  type Source,
  type SourceErrors,
} from "./SourceStep";

const FALLBACK_CURRENCY = "EUR";

/** Where an import can go (Ruling 71): open cash at a broker, kept by hand. */
export const importAccounts = (accounts: Account[]) =>
  accounts.filter(
    (a) =>
      a.kind === "manual" && a.manual_kind === "broker_cash" && !a.archived_at,
  );

type Screen =
  | { name: "source" }
  | { name: "review"; preview: ImportPreview }
  | { name: "result"; result: Result; skipped: string[] };

/**
 * The broker import (UX review A): one dialog, three screens. "Import from a broker" (the
 * broker, the account, the export), "Review" (each line's listing, its lots and who they are
 * for, the cash) and "Imported" (what was saved, and the prices coming in). Nothing is saved
 * before Save; closing the review after a change asks first. Mounted only while open.
 */
export function ImportDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const accounts = useAccounts();
  if (accounts.isError)
    return (
      <Dialog
        open
        size="lg"
        onClose={onClose}
        title={t("investments.import.title")}
      >
        <Alert tone="danger" role="alert">
          {errorMessage(accounts.error, t)}
        </Alert>
        <DialogActions inset="lg">
          <Button variant="secondary" onClick={onClose}>
            {t("common.close")}
          </Button>
        </DialogActions>
      </Dialog>
    );
  if (!accounts.data) return null;
  return <ImportFlow accounts={accounts.data} onClose={onClose} />;
}

function ImportFlow({
  accounts,
  onClose,
}: {
  accounts: Account[];
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const locale = useLocale();
  const household = useHousehold();
  const baseCurrency = household.data?.base_currency || FALLBACK_CURRENCY;
  const children = useActiveChildren();
  const eligible = importAccounts(accounts).sort((a, b) =>
    a.display_name.localeCompare(b.display_name),
  );

  const [screen, setScreen] = useState<Screen>({ name: "source" });
  const [source, setSource] = useState<Source>(() => ({
    broker: null,
    account: eligible.length ? "" : NEW_ACCOUNT,
    newName: "",
    newCurrency: baseCurrency,
    files: {},
  }));
  // The currency follows the household's once it is known, until someone picks one.
  const currencyPicked = useRef(false);
  useEffect(() => {
    if (!currencyPicked.current && household.data)
      setSource((s) => ({ ...s, newCurrency: baseCurrency }));
  }, [household.data, baseCurrency]);

  const [errors, setErrors] = useState<SourceErrors>({});
  const [inputKeys, setInputKeys] = useState<Record<FileField, number>>({
    xtb: 0,
    portfolio: 0,
    transactions: 0,
  });
  const [failure, setFailure] = useState<{ text: string; key: number } | null>(
    null,
  );
  const [reading, setReading] = useState(false);
  const abort = useRef<AbortController | null>(null);
  const [touched, setTouched] = useState(false);
  const [saving, setSaving] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const brokerRef = useRef<HTMLInputElement>(null);
  const accountRef = useRef<HTMLSelectElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const fileRefs = {
    xtb: useRef<HTMLInputElement>(null),
    portfolio: useRef<HTMLInputElement>(null),
    transactions: useRef<HTMLInputElement>(null),
  };
  // A field to focus once it is on screen again (a remounted file input, or one revealed).
  const [focusField, setFocusField] = useState<FileField | null>(null);
  useEffect(() => {
    if (!focusField) return;
    fileRefs[focusField].current?.focus();
    setFocusField(null);
    // The refs are stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusField, inputKeys]);

  // Each screen after the first opens on its title (Back too: the button pressed is gone).
  const firstScreen = useRef(true);
  useEffect(() => {
    if (firstScreen.current) {
      firstScreen.current = false;
      return;
    }
    titleRef.current?.focus();
  }, [screen.name]);

  // Leaving while a statement is being read stops the request.
  useEffect(() => () => abort.current?.abort(), []);

  const change = (patch: Partial<Source>) => {
    setSource((s) => {
      const next = { ...s, ...patch };
      // Another broker: its files are another shape; the account stays. A new account's name
      // follows the broker until someone types one.
      if (patch.broker && patch.broker !== s.broker) {
        next.files = {};
        setErrors((e) => ({
          ...e,
          xtb: undefined,
          portfolio: undefined,
          transactions: undefined,
        }));
        if (!s.newName || s.newName === brokerName(s.broker))
          next.newName = brokerName(patch.broker);
      }
      return next;
    });
    if (patch.newCurrency) currencyPicked.current = true;
    setErrors((e) => ({
      ...e,
      ...(patch.broker ? { broker: undefined } : {}),
      ...(patch.account !== undefined ? { account: undefined } : {}),
      ...(patch.newName !== undefined ? { name: undefined } : {}),
    }));
    if (patch.broker) setFailure(null);
  };
  const brokerName = (b: Broker | null) =>
    b ? t(`investments.import.${b}`) : "";

  /** A file is checked as soon as it is picked: its type, then its size. */
  function fileProblem(field: FileField, file: File | undefined) {
    if (!file) return t("investments.import.errors.file");
    const ext = ACCEPT[field];
    if (!ext.some((x) => file.name.toLowerCase().endsWith(x)))
      return t("investments.import.errors.fileType", {
        ext: new Intl.ListFormat(i18n.language, {
          type: "disjunction",
        }).format(ext),
      });
    if (file.size > MAX_FILE_BYTES)
      return tooLargeMessage(t, locale, file.size);
    return undefined;
  }

  function onFile(field: FileField, file: File | undefined) {
    setFailure(null);
    setSource((s) => ({ ...s, files: { ...s.files, [field]: file } }));
    setErrors((e) => ({
      ...e,
      [field]: file ? fileProblem(field, file) : undefined,
    }));
  }

  function validate(): SourceErrors {
    const found: SourceErrors = {};
    if (!source.broker) found.broker = t("investments.import.errors.broker");
    else {
      if (!source.account)
        found.account = t("investments.import.errors.account");
      if (source.account === NEW_ACCOUNT && !source.newName.trim())
        found.name = t("investments.import.errors.name");
      for (const field of FILES[source.broker]) {
        const problem = fileProblem(field, source.files[field]);
        if (problem) found[field] = problem;
      }
    }
    return found;
  }

  async function review() {
    const found = validate();
    setErrors(found);
    setFailure(null);
    if (Object.values(found).some(Boolean)) {
      if (found.broker) brokerRef.current?.focus();
      else if (found.account) accountRef.current?.focus();
      else if (found.name) nameRef.current?.focus();
      else {
        const field = FILES[source.broker!].find((f) => found[f]);
        if (field) fileRefs[field].current?.focus();
      }
      return;
    }
    const files: ImportFiles =
      source.broker === "xtb"
        ? { broker: "xtb", file: source.files.xtb! }
        : {
            broker: "degiro",
            portfolio: source.files.portfolio!,
            transactions: source.files.transactions!,
          };
    const controller = new AbortController();
    abort.current = controller;
    setReading(true);
    try {
      const preview = await previewImport(
        files,
        source.account === NEW_ACCOUNT ? null : source.account,
        controller.signal,
      );
      setTouched(false);
      setScreen({ name: "review", preview });
    } catch (e) {
      if (controller.signal.aborted) return;
      // The file the server names is chosen again: its input comes back empty, focused.
      const fields = FILES[source.broker!];
      const message = previewErrorMessage(e, t);
      const named = fields.filter((f) =>
        message
          .toLowerCase()
          .includes(t(`investments.import.file.${f}`).toLowerCase()),
      );
      const cleared = named.length ? named : fields;
      setSource((s) => ({
        ...s,
        files: Object.fromEntries(
          Object.entries(s.files).filter(
            ([f]) => !cleared.includes(f as FileField),
          ),
        ),
      }));
      setInputKeys((k) => ({
        ...k,
        ...Object.fromEntries(cleared.map((f) => [f, k[f] + 1])),
      }));
      setFailure((f) => ({ text: message, key: (f?.key ?? 0) + 1 }));
      setFocusField(cleared[0]!);
    } finally {
      if (abort.current === controller) abort.current = null;
      setReading(false);
    }
  }

  /** ✕, Escape, the backdrop and Cancel: a review someone changed asks first. */
  function requestClose() {
    if (saving) return;
    abort.current?.abort();
    if (screen.name === "review" && touched) setLeaving(true);
    else onClose();
  }

  const account = accounts.find((a) => a.id === source.account);
  const destination: Destination | null =
    source.account === NEW_ACCOUNT
      ? {
          name: source.newName.trim(),
          currency: source.newCurrency,
          child: null,
          target: {
            newAccount: {
              display_name: source.newName.trim(),
              currency: source.newCurrency,
            },
          },
        }
      : account
        ? {
            name: account.display_name,
            currency: account.currency,
            child:
              children.find((c) => c.id === account.owner_child_id) ?? null,
            target: { accountId: account.id },
          }
        : null;

  const title =
    screen.name === "source"
      ? t("investments.import.title")
      : screen.name === "review"
        ? t("investments.import.review")
        : t("investments.import.result.title");

  return (
    <>
      <Dialog
        open
        // The result is a few figures: at 64rem most of the dialog would be empty.
        size={screen.name === "result" ? "md" : "lg"}
        title={title}
        titleRef={titleRef}
        initialFocus={brokerRef}
        guardClose
        closeDisabled={saving}
        onClose={requestClose}
      >
        {screen.name === "source" && (
          <>
            <SourceStep
              source={source}
              onChange={change}
              errors={errors}
              accounts={eligible}
              children={children}
              baseCurrency={baseCurrency}
              inputKeys={inputKeys}
              reading={reading}
              failure={failure?.text ?? null}
              failureKey={failure?.key ?? 0}
              brokerRef={brokerRef}
              accountRef={accountRef}
              nameRef={nameRef}
              fileRefs={fileRefs}
              onFile={onFile}
            />
            <DialogActions inset="lg">
              <Button
                variant="secondary"
                className="mr-auto"
                onClick={() => {
                  if (reading) abort.current?.abort();
                  else onClose();
                }}
              >
                {t("common.cancel")}
              </Button>
              <Button loading={reading} onClick={() => void review()}>
                {t("investments.import.review")}
              </Button>
            </DialogActions>
          </>
        )}
        {screen.name === "review" && destination && (
          <ImportReview
            preview={screen.preview}
            destination={destination}
            activeChildren={children}
            onUseCurrency={(currency) => {
              currencyPicked.current = true;
              setSource((s) => ({ ...s, newCurrency: currency }));
            }}
            onBack={() => {
              setTouched(false);
              setScreen({ name: "source" });
            }}
            onTouched={() => setTouched(true)}
            onSaving={setSaving}
            onDone={(result, skipped) => {
              setSaving(false);
              setScreen({ name: "result", result, skipped });
            }}
          />
        )}
        {screen.name === "result" && (
          <ImportResult
            result={screen.result}
            skipped={screen.skipped}
            onDone={onClose}
          />
        )}
      </Dialog>
      {/* Beside the import, never inside it: a nested dialog's close would reach its handler. */}
      <ConfirmDialog
        open={leaving}
        title={t("investments.import.leave.title")}
        body={t("investments.import.leave.body")}
        confirmLabel={t("investments.import.leave.confirm")}
        cancelLabel={t("investments.import.leave.cancel")}
        onConfirm={() => {
          setLeaving(false);
          onClose();
        }}
        onCancel={() => setLeaving(false)}
      />
    </>
  );
}
