import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type MutableRefObject,
  type ReactNode,
  type Ref,
} from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  ChevronRight,
  Circle,
  FileCheck,
  FolderOpen,
} from "lucide-react";
import { AppLink } from "@/app/AppLink";
import { Alert } from "@/shared/ui/Alert";
import { Button, Spinner, buttonClass } from "@/shared/ui/Button";
import { FieldError } from "@/shared/ui/field";
import { Input } from "@/shared/ui/Input";
import { PasswordInput } from "@/shared/ui/PasswordInput";
import { isApiError } from "@/shared/api/errors";
import { formatRelative } from "@/shared/format";
import { useNow } from "@/shared/useNow";
import { useHousehold } from "@/features/household/useHousehold";
import type { RestartingSearch } from "@/features/restart/search";
import { FileName } from "../parts";
import { formatSize } from "../time";
import {
  describeRefusal,
  restoreReason,
  type Refusal,
  type RestoreField,
} from "./restoreErrors";
import { readyBoot, RestoreLost, uploadRestore } from "./uploadRestore";

type Mode = "admin" | "setup";

type Phase =
  | { kind: "idle" }
  // Asking finpanel which process answers, before anything is sent.
  | { kind: "preparing" }
  | { kind: "uploading"; loaded: number; total: number }
  | { kind: "restoring"; total: number; since: number };

type Focus = RestoreField | "alert" | "submit" | "stop" | "stage";

/** The server's MAX_BACKUP_BYTES: a bigger backup would upload for minutes, then be refused. */
export const MAX_BACKUP_BYTES = 200 * 1024 * 1024;
const CONFIRM = "replace everything";
// master_key.parse, once the whitespace is gone: 32 bytes in base64.
const KEY_FORMAT = /^[A-Za-z0-9+/]{43}=$/;
// DOM order, for the first invalid control.
const ORDER: RestoreField[] = ["files", "key", "password", "confirm", "token"];
const WIDE = "w-full sm:w-auto";
const percentOf = (loaded: number, total: number) =>
  total > 0 ? Math.min(100, Math.floor((loaded / total) * 100)) : 0;

/** The key's error, as master_key.parse would judge it; undefined when it reads as a key. */
export function keyError(value: string, t: TFunction): string | undefined {
  const squeezed = value.replace(/\s+/g, "");
  if (!squeezed) return t("backup.restore.key.required");
  if (!KEY_FORMAT.test(squeezed)) return t("backup.restore.reason.not_a_key");
  return undefined;
}

type Props = {
  /** "admin": password and typed confirmation, the dialog's footer. "setup": the setup
   *  token, the wizard's footer. */
  mode: Mode;
  /** The server took it (or its outcome must be found): where the restarting page starts. */
  onRestored: (landing: RestartingSearch) => void;
  /** True from the upload until the answer: the caller blocks closing. */
  onBusy?: (busy: boolean) => void;
  /** Cancel (admin) or Back (setup). */
  onLeave: () => void;
  /** Gets the Choose files button, for a dialog's initial focus. */
  chooseRef?: Ref<HTMLButtonElement>;
};

/**
 * Restoring a backup, shared by Admin → Backups (in a dialog) and a fresh install's first
 * screen. One picker takes both files and sorts them by name; the key, then the password and
 * confirmation (Admin) or the setup token (setup). Then a three-step view: the upload with its
 * progress (Stop upload aborts it), the server checking and restoring (which can't be
 * stopped), and the restart, which the restarting page follows. A refusal brings the form back
 * with every value kept and says what to fix, under the field it belongs to when there is one.
 */
export function RestoreForm({
  mode,
  onRestored,
  onBusy,
  onLeave,
  chooseRef,
}: Props) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  // The household's locale for file sizes; before a login exists there is none to read.
  const household = useHousehold(mode === "admin");
  const locale = household.data?.locale || i18n.language;
  const via = mode;

  const warnId = useId();
  const filesLabelId = useId();
  const filesHintId = useId();
  const filesErrorId = useId();

  const [backup, setBackup] = useState<File | null>(null);
  const [check, setCheck] = useState<File | null>(null);
  const [key, setKey] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [token, setToken] = useState("");
  const [errors, setErrors] = useState<Partial<Record<RestoreField, string>>>(
    {},
  );
  const [alert, setAlert] = useState<Refusal | null>(null);
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const [announcement, setAnnouncement] = useState("");
  const busy = phase.kind !== "idle";
  // The upload and the restore replace the fields with the stage view.
  const working = phase.kind === "uploading" || phase.kind === "restoring";

  const inputRef = useRef<HTMLInputElement>(null);
  const chooseButton = useRef<HTMLButtonElement | null>(null);
  const keyRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const confirmRef = useRef<HTMLInputElement>(null);
  const tokenRef = useRef<HTMLInputElement>(null);
  const alertRef = useRef<HTMLDivElement>(null);
  const submitRef = useRef<HTMLButtonElement>(null);
  const stopRef = useRef<HTMLButtonElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);

  // The api process before this restore, from GET /ready right before sending.
  const boot = useRef("");
  const abort = useRef<AbortController | null>(null);
  const announcedQuarter = useRef(0);
  // The page is about to be left for the restarting page: nothing more to guard.
  const leaving = useRef(false);
  // Where focus goes once the next render is on screen: the pressed button is often
  // disabled or gone, and focus must never fall to <body> inside a modal.
  const focusNext = useRef<Focus | null>(null);

  const setChoose = useCallback(
    (el: HTMLButtonElement | null) => {
      chooseButton.current = el;
      if (typeof chooseRef === "function") chooseRef(el);
      else if (chooseRef)
        (chooseRef as MutableRefObject<HTMLButtonElement | null>).current = el;
    },
    [chooseRef],
  );

  useEffect(() => {
    const target = focusNext.current;
    if (!target) return;
    focusNext.current = null;
    const element = {
      files: chooseButton,
      key: keyRef,
      password: passwordRef,
      confirm: confirmRef,
      token: tokenRef,
      alert: alertRef,
      submit: submitRef,
      stop: stopRef,
      stage: stageRef,
    }[target].current;
    element?.focus();
    element?.scrollIntoView({ block: "nearest" });
  });

  // Closing or reloading the tab mid-upload loses it: the browser asks first.
  useEffect(() => {
    if (!working) return;
    const guard = (e: BeforeUnloadEvent) => {
      if (leaving.current) return;
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", guard);
    return () => window.removeEventListener("beforeunload", guard);
  }, [working]);

  // Leaving before the last byte is out cancels: nothing more is sent. Once it is out, the
  // controller is gone (the server restores whether or not anyone waits).
  useEffect(() => () => abort.current?.abort(), []);

  const setFieldError = (field: RestoreField, message: string | undefined) =>
    setErrors((e) => ({ ...e, [field]: message }));

  /** A field changed: its error and any alert are out of date. */
  const edited = (field: RestoreField) => {
    setFieldError(field, undefined);
    setAlert(null);
  };

  function choose(list: FileList | null) {
    const files = list ? [...list] : [];
    // So choosing the same file again still fires change.
    if (inputRef.current) inputRef.current.value = "";
    if (files.length === 0) return;
    setAlert(null);
    const refuse = (message: string) => setFieldError("files", message);
    const tooMany = t("backup.restore.files.tooMany");
    if (files.length > 2) return refuse(tooMany);
    let chosenBackup: File | null = null;
    let chosenCheck: File | null = null;
    for (const file of files) {
      const name = file.name.toLowerCase();
      if (name.endsWith(".hmac")) {
        if (chosenCheck) return refuse(tooMany);
        chosenCheck = file;
      } else if (name.endsWith(".enc")) {
        if (chosenBackup) return refuse(tooMany);
        chosenBackup = file;
      } else {
        return refuse(t("backup.restore.files.notBackup", { name: file.name }));
      }
    }
    if (chosenBackup && chosenBackup.size > MAX_BACKUP_BYTES)
      return refuse(t("backup.restore.reason.too_large"));
    if (chosenBackup) setBackup(chosenBackup);
    if (chosenCheck) setCheck(chosenCheck);
    setFieldError("files", undefined);
  }

  function filesError(): string | undefined {
    if (!backup && !check) return t("backup.restore.files.missingBoth");
    if (!backup) return t("backup.restore.files.missingBackup");
    if (!check) return t("backup.restore.files.missingCheck");
    return undefined;
  }

  const passwordError = (v: string) =>
    v ? undefined : t("backup.restore.password.required");
  const confirmError = (v: string) =>
    v.trim().toLowerCase() === CONFIRM
      ? undefined
      : t("backup.restore.confirm.missing");
  const tokenError = (v: string) =>
    v.trim() ? undefined : t("backup.restore.token.required");

  function idle(focus: Focus) {
    abort.current = null;
    focusNext.current = focus;
    setPhase({ kind: "idle" });
    onBusy?.(false);
  }

  /** Cancelled before anything was sent. A host that keeps the form (rather than closing it)
   *  gets it back, ready to send; in one that closed it, this changes nothing. */
  function cancelled() {
    abort.current = null;
    setPhase({ kind: "idle" });
    onBusy?.(false);
  }

  function land(landing: RestartingSearch, clearCache: boolean) {
    leaving.current = true;
    abort.current = null;
    // Everything cached belongs to the database that was replaced.
    if (clearCache) qc.clear();
    onBusy?.(false);
    onRestored(landing);
  }

  function refused(refusal: Refusal) {
    if (refusal.field) {
      setFieldError(refusal.field, refusal.message);
      idle(refusal.field);
    } else {
      setAlert(refusal);
      idle("alert");
    }
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    // The controller exists from the click on: a second Enter in the same tick sends nothing.
    if (busy || abort.current) return;
    setAlert(null);
    const found: Partial<Record<RestoreField, string>> = {
      files: filesError(),
      key: keyError(key, t),
      ...(mode === "admin"
        ? { password: passwordError(password), confirm: confirmError(confirm) }
        : { token: tokenError(token) }),
    };
    setErrors(found);
    const first = ORDER.find((f) => found[f]);
    if (first || !backup || !check) {
      focusNext.current = first ?? "files";
      return;
    }

    // From here Cancel, Back or leaving aborts: before the upload, during it.
    const controller = new AbortController();
    abort.current = controller;
    setPhase({ kind: "preparing" });
    onBusy?.(true);
    try {
      boot.current = await readyBoot(controller.signal);
    } catch {
      if (controller.signal.aborted) return cancelled();
      setAlert({
        message: t("backup.restore.errors.noAnswer"),
        tone: "danger",
      });
      idle("alert");
      return;
    }
    // Cancelled while finpanel was asked: the form may be gone, and nothing may be sent.
    if (controller.signal.aborted) return cancelled();
    const form = new FormData();
    form.append("backup", backup);
    form.append("sidecar", check);
    // As typed: the server squeezes the whitespace itself.
    form.append("key", key);
    if (mode === "admin") {
      form.append("password", password);
      form.append("confirm", confirm);
    }
    announcedQuarter.current = 0;
    let uploadedAt = 0;
    focusNext.current = "stop";
    setPhase({ kind: "uploading", loaded: 0, total: backup.size + check.size });
    setAnnouncement(t("backup.restore.announce.uploading"));
    try {
      const result = await uploadRestore(
        mode === "admin" ? "/backup/restore" : "/setup/restore",
        form,
        {
          setupToken: mode === "setup" ? token : undefined,
          signal: controller.signal,
          on: {
            progress: (loaded, total) => {
              setPhase((p) =>
                p.kind === "uploading"
                  ? { kind: "uploading", loaded, total }
                  : p,
              );
              // Once at 25, 50 and 75 percent: never every percent.
              const quarter = Math.floor(percentOf(loaded, total) / 25);
              if (quarter > announcedQuarter.current && quarter < 4) {
                announcedQuarter.current = quarter;
                setAnnouncement(
                  t("backup.restore.announce.progress", {
                    percent: quarter * 25,
                  }),
                );
              }
            },
            uploaded: () => {
              uploadedAt = Date.now();
              // Nothing can stop it now: neither Stop nor leaving the page aborts.
              abort.current = null;
              focusNext.current = "stage";
              setPhase((p) => ({
                kind: "restoring",
                total: p.kind === "uploading" ? p.total : 0,
                since: uploadedAt,
              }));
              setAnnouncement(t("backup.restore.announce.uploaded"));
            },
          },
        },
      );
      land(
        result.state === "restart_required"
          ? {
              state: "required",
              boot: result.boot_id,
              via,
              ...(result.key_source === "generated"
                ? {}
                : { source: result.key_source }),
            }
          : { state: "restarting", boot: result.boot_id, via },
        true,
      );
    } catch (err) {
      if (err instanceof RestoreLost) {
        // The restore may have gone through: a retry would only meet "running", or restore
        // twice. The restarting page finds out how it ended.
        land(
          {
            state: "check",
            boot: boot.current,
            via,
            since: uploadedAt || Date.now(),
          },
          false,
        );
        return;
      }
      if (err instanceof DOMException && err.name === "AbortError") {
        setAnnouncement(t("backup.restore.announce.stopped"));
        idle("submit");
        return;
      }
      if (
        isApiError(err) &&
        err.status === 500 &&
        restoreReason(err) === "restart_needed"
      ) {
        // Not an error: finpanel is restarting itself to finish the restore.
        land({ state: "finishing", boot: boot.current, via }, true);
        return;
      }
      refused(
        describeRefusal(err, t, {
          mode,
          backupName: backup.name,
          checkName: check.name,
        }),
      );
    }
  }

  const mismatch = !!backup && !!check && check.name !== `${backup.name}.hmac`;
  const submitLabel = t(
    mode === "admin"
      ? "backup.restore.submitAdmin"
      : "backup.restore.submitSetup",
  );

  const alertAction =
    alert?.action === "wait" ? (
      <Button
        variant="secondary"
        size="sm"
        onClick={() =>
          land(
            {
              state: "check",
              boot: boot.current,
              via,
              since: Date.now(),
              from: "running",
            },
            false,
          )
        }
      >
        {t("backup.restore.waitForIt")}
      </Button>
    ) : alert?.action === "signIn" ? (
      <AppLink to="/login" className={buttonClass("secondary", "sm")}>
        {t("backup.restore.signIn")}
      </AppLink>
    ) : undefined;

  // Before anything is sent, leaving also cancels the question to finpanel.
  const leave = () => {
    abort.current?.abort();
    onLeave();
  };
  const left =
    phase.kind === "idle" || phase.kind === "preparing" ? (
      mode === "admin" ? (
        <Button variant="secondary" className={WIDE} onClick={leave}>
          {t("common.cancel")}
        </Button>
      ) : (
        <Button
          variant="secondary"
          onClick={leave}
          // The arrow is decoration, and it has to flip in a right-to-left language.
          icon={
            <ArrowLeft aria-hidden="true" className="h-4 w-4 rtl:rotate-180" />
          }
        >
          {t("common.back")}
        </Button>
      )
    ) : phase.kind === "uploading" ? (
      <Button
        ref={stopRef}
        variant="secondary"
        className={mode === "admin" ? WIDE : ""}
        onClick={() => abort.current?.abort()}
      >
        {t("backup.restore.stop")}
      </Button>
    ) : (
      // Left of the button. In the dialog's footer, which stacks reversed on a phone, it is
      // moved last so it shows above the button there.
      <p
        className={`text-xs text-text-muted ${mode === "admin" ? "order-last sm:order-none" : ""}`}
      >
        {t("backup.restore.cantStop")}
      </p>
    );

  const submitButton = (
    <Button
      ref={submitRef}
      type="submit"
      variant={mode === "admin" ? "danger" : "primary"}
      loading={busy}
      aria-describedby={mode === "admin" ? warnId : undefined}
      className={mode === "admin" ? WIDE : ""}
    >
      {submitLabel}
    </Button>
  );

  return (
    <form
      noValidate
      onSubmit={(e) => void submit(e)}
      className="flex flex-col gap-5"
    >
      {mode === "admin" && (
        <Alert
          tone="warning"
          id={warnId}
          title={t("backup.restore.warning.title")}
        >
          {t("backup.restore.warning.body")}
        </Alert>
      )}

      {/* Hidden while uploading and restoring, never unmounted: a refusal brings back the
          files and every typed value. */}
      <div hidden={working}>
        <div className="flex flex-col gap-5">
          <div
            role="group"
            aria-labelledby={filesLabelId}
            aria-describedby={
              errors.files ? `${filesErrorId} ${filesHintId}` : filesHintId
            }
            className="flex flex-col gap-2"
          >
            <p id={filesLabelId} className="text-sm font-medium text-text">
              {t("backup.restore.files.label")}
            </p>
            <div>
              <Button
                ref={setChoose}
                variant="secondary"
                icon={<FolderOpen aria-hidden="true" className="h-4 w-4" />}
                aria-describedby={errors.files ? filesErrorId : undefined}
                onClick={() => inputRef.current?.click()}
              >
                {t("backup.restore.files.choose")}
              </Button>
            </div>
            {/* The visible control is the button above: the native input's own text ("2
                files", or the last name only) would contradict the list below. */}
            <input
              ref={inputRef}
              type="file"
              multiple
              accept=".enc,.hmac"
              className="sr-only"
              tabIndex={-1}
              aria-hidden="true"
              aria-label={t("backup.restore.files.label")}
              aria-invalid={!!errors.files}
              onChange={(e) => choose(e.target.files)}
            />
            <ul className="flex flex-col gap-1 text-sm">
              <FileSlot
                label={t("backup.restore.files.backup")}
                file={backup}
                locale={locale}
              />
              <FileSlot
                label={t("backup.restore.files.check")}
                file={check}
                locale={locale}
              />
            </ul>
            {errors.files && (
              <FieldError id={filesErrorId}>{errors.files}</FieldError>
            )}
            <div id={filesHintId} className="flex flex-col gap-1">
              <p className="text-xs text-text-muted">
                {t("backup.restore.files.hint")}
              </p>
              <p className="text-xs text-text-muted">
                {t("backup.restore.files.zipHint")}
              </p>
              {mismatch && (
                <p className="flex items-start gap-1.5 text-xs text-text-muted">
                  <AlertTriangle
                    aria-hidden="true"
                    className="mt-px h-3.5 w-3.5 shrink-0"
                  />
                  {t("backup.restore.files.mismatch")}
                </p>
              )}
            </div>
          </div>

          <div className="flex flex-col gap-2">
            <PasswordInput
              ref={keyRef}
              label={t("backup.restore.key.label")}
              hint={t("backup.restore.key.hint")}
              // Not a sign-in password: kept out of password managers, so none offers to
              // save the key as finpanel's login.
              textMasked
              eyeLabels={{
                show: t("backup.restore.key.show"),
                hide: t("backup.restore.key.hide"),
              }}
              name="restore-key"
              autoComplete="off"
              data-1p-ignore=""
              data-lpignore="true"
              data-bwignore=""
              data-form-type="other"
              spellCheck={false}
              autoCapitalize="off"
              autoCorrect="off"
              // The key's characters in monospace; its label and hint stay as they are.
              className="w-full max-w-md [&_input]:font-mono"
              value={key}
              error={errors.key}
              onChange={(e) => {
                setKey(e.target.value);
                edited("key");
              }}
              onBlur={() => setFieldError("key", keyError(key, t))}
            />
            <details className="group max-w-md rounded-md border border-border">
              <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-md px-4 text-sm font-medium text-text hover:bg-surface-subtle [&::-webkit-details-marker]:hidden">
                <ChevronRight
                  aria-hidden="true"
                  className="h-4 w-4 shrink-0 text-text-muted transition-transform group-open:rotate-90 rtl:rotate-180 rtl:group-open:rotate-90"
                />
                {t("backup.restore.key.help.summary")}
              </summary>
              <p className="max-w-prose border-t border-border p-4 text-sm text-text-muted">
                {t("backup.restore.key.help.body")}
              </p>
            </details>
          </div>

          {mode === "admin" ? (
            <>
              <PasswordInput
                ref={passwordRef}
                label={t("backup.restore.password.label")}
                hint={t("backup.restore.password.hint")}
                name="password"
                autoComplete="current-password"
                className="w-full max-w-md"
                value={password}
                error={errors.password}
                onChange={(e) => {
                  setPassword(e.target.value);
                  edited("password");
                }}
                onBlur={() =>
                  setFieldError("password", passwordError(password))
                }
              />
              <Input
                ref={confirmRef}
                label={t("backup.restore.confirm.label")}
                autoComplete="off"
                spellCheck={false}
                autoCapitalize="off"
                className="w-full max-w-md"
                value={confirm}
                error={errors.confirm}
                onChange={(e) => {
                  setConfirm(e.target.value);
                  edited("confirm");
                }}
                onBlur={() => setFieldError("confirm", confirmError(confirm))}
              />
            </>
          ) : (
            // The account step's label, hint and refusal: one token under one name.
            <Input
              ref={tokenRef}
              label={t("setup.account.bootstrapToken")}
              hint={t("setup.account.tokenHint")}
              autoComplete="off"
              spellCheck={false}
              className="w-full max-w-md font-mono"
              value={token}
              error={errors.token}
              onChange={(e) => {
                setToken(e.target.value);
                edited("token");
              }}
              onBlur={() => setFieldError("token", tokenError(token))}
            />
          )}
        </div>
      </div>

      {(phase.kind === "uploading" || phase.kind === "restoring") && (
        <StageView phase={phase} locale={locale} stageRef={stageRef} />
      )}

      {alert && (
        // Focused, so a screen reader reads it: it has no role of its own.
        <div ref={alertRef} tabIndex={-1}>
          <Alert tone={alert.tone} action={alertAction}>
            {alert.message}
          </Alert>
        </div>
      )}

      {/* Mounted from the first render, so each phase is announced. Errors are alerts. */}
      <p className="sr-only" aria-live="polite" aria-atomic="true">
        {announcement}
      </p>

      {mode === "admin" ? (
        // Cancel or Stop upload on the left, the one danger action on the right; on a phone
        // the danger button is on top and both are full width.
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-between">
          {left}
          {submitButton}
        </div>
      ) : (
        // WizardActions' look. It can't take a replaceable left slot (Stop upload, the
        // can't-stop line), so its classes are copied here.
        <div className="mt-2 flex flex-wrap items-center gap-2 border-t border-border pt-5">
          {left}
          <div className="ml-auto">{submitButton}</div>
        </div>
      )}
    </form>
  );
}

function FileSlot({
  label,
  file,
  locale,
}: {
  label: string;
  file: File | null;
  locale: string;
}) {
  const { t } = useTranslation();
  // An icon and words in both states, never colour alone.
  return (
    <li className="flex flex-wrap items-baseline gap-x-2">
      {file ? (
        <FileCheck
          aria-hidden="true"
          className="h-4 w-4 shrink-0 self-center text-text-muted"
        />
      ) : (
        <Circle
          aria-hidden="true"
          className="h-4 w-4 shrink-0 self-center text-text-muted"
        />
      )}
      <span className="font-medium text-text">{label}</span>
      {file ? (
        <span className="min-w-0 text-xs text-text">
          <FileName name={file.name} />
          {` · ${formatSize(file.size, locale)}`}
        </span>
      ) : (
        <span className="text-text-muted">
          {t("backup.restore.files.notChosen")}
        </span>
      )}
    </li>
  );
}

type StepState = "done" | "current" | "todo";

function Step({
  state,
  text,
  children,
}: {
  state: StepState;
  text: string;
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  const icon =
    state === "done" ? (
      <CheckCircle2 aria-hidden="true" className="h-4 w-4 text-success" />
    ) : state === "current" ? (
      <Spinner />
    ) : (
      <Circle aria-hidden="true" className="h-4 w-4 text-text-muted" />
    );
  return (
    <li
      aria-current={state === "current" ? "step" : undefined}
      className="flex gap-3"
    >
      <span className="mt-0.5 shrink-0 text-text">{icon}</span>
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <p
          className={
            state === "todo"
              ? "text-sm text-text-muted"
              : "text-sm font-medium text-text"
          }
        >
          {text}
          <span className="sr-only">
            {" "}
            ({t(`backup.restore.stage.${state}`)})
          </span>
        </p>
        {children}
      </div>
    </li>
  );
}

/** "Started 12 seconds ago", ticking every second while the server restores. */
function Elapsed({ since }: { since: number }) {
  const { t, i18n } = useTranslation();
  const now = useNow(1000);
  return (
    <p className="text-xs text-text-muted tabular-nums">
      {t("jobs.active.running", {
        when: formatRelative(new Date(since).toISOString(), i18n.language, now),
      })}
    </p>
  );
}

function StageView({
  phase,
  locale,
  stageRef,
}: {
  phase: Extract<Phase, { kind: "uploading" | "restoring" }>;
  locale: string;
  stageRef: Ref<HTMLDivElement>;
}) {
  const { t } = useTranslation();
  const uploadTextId = useId();
  const headingId = useId();
  const uploading = phase.kind === "uploading";
  const percent = uploading ? percentOf(phase.loaded, phase.total) : 100;
  return (
    // Takes focus once the upload is done: the Stop button it had is gone.
    <div
      ref={stageRef}
      tabIndex={-1}
      aria-labelledby={headingId}
      className="flex flex-col gap-3"
    >
      <h3 id={headingId} className="sr-only">
        {t("backup.restore.stage.label")}
      </h3>
      <ol
        aria-label={t("backup.restore.stage.label")}
        className="flex flex-col gap-3"
      >
        <Step
          state={uploading ? "current" : "done"}
          text={
            uploading
              ? t("backup.restore.stage.upload")
              : t("backup.restore.stage.uploaded", {
                  total: formatSize(phase.total, locale),
                })
          }
        >
          {uploading && (
            <>
              {/* No shared progress bar exists: built here from tokens only. */}
              <div
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={percent}
                aria-labelledby={uploadTextId}
                className="h-2 w-full rounded-full bg-border-strong"
              >
                <div
                  className="h-2 rounded-full bg-primary"
                  style={{ width: `${percent}%` }}
                />
              </div>
              <p id={uploadTextId} className="text-sm text-text tabular-nums">
                {t("backup.restore.uploading", {
                  loaded: formatSize(phase.loaded, locale),
                  total: formatSize(phase.total, locale),
                  percent,
                })}
              </p>
            </>
          )}
        </Step>
        <Step
          state={uploading ? "todo" : "current"}
          text={t("backup.restore.stage.restore")}
        >
          {phase.kind === "restoring" && (
            <>
              <p className="text-sm text-text">
                {t("backup.restore.restoring")}
              </p>
              <Elapsed since={phase.since} />
              <p className="text-xs text-text-muted">
                {t("backup.restore.keepOpen")}
              </p>
            </>
          )}
        </Step>
        <Step state="todo" text={t("backup.restore.stage.restart")} />
      </ol>
    </div>
  );
}
