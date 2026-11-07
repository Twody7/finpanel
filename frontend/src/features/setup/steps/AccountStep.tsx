import { useEffect, useRef, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { Check, ChevronRight } from "lucide-react";
import { Alert } from "@/shared/ui/Alert";
import { Input } from "@/shared/ui/Input";
import { Button, buttonClass } from "@/shared/ui/Button";
import { AppLink } from "@/app/AppLink";
import { isApiError, splitFieldErrors } from "@/shared/api/errors";
import { errorMessage } from "@/shared/api/errorMessage";
import { useBootstrap } from "@/features/household/useHousehold";
import { useSetupStatus } from "@/features/auth/useSession";
import { TotpEnrolment } from "@/features/auth/TotpEnrolment";
import { usernameProblem } from "@/features/auth/username";
import {
  NewPasswordFields,
  newPasswordProblemKey,
  usePasswordScore,
} from "@/features/auth/NewPasswordFields";
import { WizardActions } from "../WizardActions";

const FIELDS = ["username", "password", "bootstrap_token"] as const;
type Field = (typeof FIELDS)[number] | "confirm";
type FieldErrors = Partial<Record<Field, string>>;

type Props = {
  onDone: () => void;
  /** Back to a fresh install's first screen. Offered only until the account exists: it can't
   *  be undone. */
  onBack?: () => void;
};

export function AccountStep({ onDone, onBack }: Props) {
  const { t } = useTranslation();
  const heading = useRef<HTMLHeadingElement>(null);
  // The step is reached by choosing "Set up a new finpanel": focus moves to its title.
  useEffect(() => heading.current?.focus(), []);
  const bootstrap = useBootstrap();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [bootstrapToken, setBootstrapToken] = useState("");
  // The token is always required today (the api generates one when the operator set none);
  // the status flag keeps the door open for a future opt-out. A 403 also turns it on.
  const status = useSetupStatus();
  const [tokenRejected, setTokenRejected] = useState(false);
  const needsToken =
    tokenRejected || (status.data?.bootstrap_token_required ?? true);
  const [error, setError] = useState<string | null>(null);
  // A restore holds finpanel: its swap would replace any login made now.
  const [restoreRunning, setRestoreRunning] = useState(false);
  const [serverErrors, setServerErrors] = useState<FieldErrors>({});
  const [touched, setTouched] = useState<Partial<Record<Field, boolean>>>({});
  const [submitted, setSubmitted] = useState(false);
  const [bootstrapped, setBootstrapped] = useState(false);

  const score = usePasswordScore(password);

  /** Client-side rules, mirrored from the API, so obvious mistakes never leave the browser. */
  function validate(): FieldErrors {
    const errors: FieldErrors = {};
    const problem = usernameProblem(username);
    if (problem === "tooShort")
      errors.username = t("setup.account.usernameTooShort");
    else if (problem === "tooLong")
      errors.username = t("setup.account.usernameTooLong");
    else if (problem === "chars")
      errors.username = t("setup.account.usernameChars");
    const pw = newPasswordProblemKey(password, score);
    if (pw) errors.password = t(pw);
    if (confirm !== password) errors.confirm = t("setup.account.mismatch");
    return errors;
  }

  // Validation runs on every render from the current values; a message is shown as soon as
  // its field has been left (blur) or the form was submitted. A server-side message for the
  // field takes precedence until the value changes.
  const clientErrors = validate();
  const shownError = (field: Field): string | undefined =>
    serverErrors[field] ??
    (touched[field] || submitted ? clientErrors[field] : undefined);
  const touch = (field: Field) => () =>
    setTouched((prev) => ({ ...prev, [field]: true }));
  const edit = (field: Field, set: (v: string) => void) => (value: string) => {
    set(value);
    if (serverErrors[field])
      setServerErrors((prev) => ({ ...prev, [field]: undefined }));
  };

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setRestoreRunning(false);
    setSubmitted(true);
    if (Object.keys(clientErrors).length > 0) return;
    try {
      await bootstrap.mutateAsync({
        username: username.trim(),
        password,
        ...(needsToken ? { bootstrap_token: bootstrapToken.trim() } : {}),
      });
      setBootstrapped(true);
    } catch (err) {
      if (isApiError(err) && err.status === 403 && err.type === "forbidden") {
        setTokenRejected(true);
        setServerErrors((prev) => ({
          ...prev,
          bootstrap_token: t("setup.account.tokenRequired"),
        }));
        return;
      }
      if (
        isApiError(err) &&
        err.status === 409 &&
        err.extensions.reason === "running"
      ) {
        // The server's sentence says to reload, which shows this same form: say what comes next.
        setRestoreRunning(true);
        return;
      }
      // Server-side validation lands under the matching field; anything else shows once below.
      const { fields, rest } = splitFieldErrors(err, FIELDS);
      setServerErrors(fields);
      if (rest.length > 0) setError(rest.map((r) => r.message).join(" "));
      else if (Object.keys(fields).length === 0) setError(errorMessage(err, t));
    }
  }

  if (bootstrapped) {
    return (
      <div className="flex flex-col gap-5">
        {/* Re-rendering under the same heading read as "the form vanished"; say what
            happened instead. */}
        <div className="flex items-center gap-3">
          <span
            aria-hidden="true"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-success/10 text-success ring-1 ring-inset ring-success/40"
          >
            <Check className="h-5 w-5" />
          </span>
          <h2 className="text-lg font-semibold tracking-tight text-text">
            {t("setup.account.created", { username: username.trim() })}
          </h2>
        </div>
        <details className="group rounded-md border border-border">
          <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-md px-4 text-sm font-medium text-text hover:bg-surface-subtle [&::-webkit-details-marker]:hidden">
            <ChevronRight
              aria-hidden="true"
              className="h-4 w-4 shrink-0 text-text-muted transition-transform group-open:rotate-90 rtl:rotate-180 rtl:group-open:rotate-90"
            />
            {t("setup.account.totpPrompt")}
          </summary>
          <div className="border-t border-border p-4">
            <TotpEnrolment enabled={false} />
          </div>
        </details>
        <WizardActions
          primary={
            <Button type="button" onClick={onDone}>
              {t("setup.account.continue")}
            </Button>
          }
        />
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-5">
      <div className="flex flex-col gap-1">
        <h2
          ref={heading}
          tabIndex={-1}
          className="text-lg font-semibold tracking-tight text-text"
        >
          {t("setup.account.title")}
        </h2>
        <p className="text-sm text-text-muted">{t("setup.account.intro")}</p>
      </div>
      <Input
        label={t("setup.account.username")}
        type="text"
        autoComplete="username"
        value={username}
        onChange={(e) => edit("username", setUsername)(e.target.value)}
        onBlur={touch("username")}
        required
        error={shownError("username")}
      />
      <NewPasswordFields
        password={password}
        confirm={confirm}
        score={score}
        onPasswordChange={edit("password", setPassword)}
        onConfirmChange={edit("confirm", setConfirm)}
        onPasswordBlur={touch("password")}
        onConfirmBlur={touch("confirm")}
        passwordLabel={t("setup.account.password")}
        confirmLabel={t("setup.account.confirmPassword")}
        passwordError={shownError("password")}
        confirmError={shownError("confirm")}
      />
      {needsToken && (
        <Input
          label={t("setup.account.bootstrapToken")}
          hint={t("setup.account.tokenHint")}
          autoComplete="off"
          className="font-mono"
          value={bootstrapToken}
          onChange={(e) =>
            edit("bootstrap_token", setBootstrapToken)(e.target.value)
          }
          onBlur={touch("bootstrap_token")}
          required
          error={shownError("bootstrap_token")}
        />
      )}
      {error && (
        <Alert tone="danger" role="alert">
          {error}
        </Alert>
      )}
      {restoreRunning && (
        <Alert
          tone="info"
          role="alert"
          action={
            <AppLink to="/login" className={buttonClass("secondary", "sm")}>
              {t("backup.restore.signIn")}
            </AppLink>
          }
        >
          {t("setup.account.restoreRunning")}
        </Alert>
      )}
      <WizardActions
        // Not while the account is being made: leaving then would hide a login that exists.
        onBack={bootstrap.isPending ? undefined : onBack}
        primary={
          <Button type="submit" loading={bootstrap.isPending}>
            {t("setup.account.submit")}
          </Button>
        }
      />
    </form>
  );
}
