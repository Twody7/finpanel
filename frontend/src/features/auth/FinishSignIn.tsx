import { useEffect, useRef, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { LogOut } from "lucide-react";
import { Alert } from "@/shared/ui/Alert";
import { AnimatedLogo } from "@/shared/ui/AnimatedLogo";
import { Button } from "@/shared/ui/Button";
import { Card } from "@/shared/ui/Card";
import { PasswordInput } from "@/shared/ui/PasswordInput";
import { ThemeToggle } from "@/shared/ui/ThemeToggle";
import { isApiError, splitFieldErrors } from "@/shared/api/errors";
import { errorMessage } from "@/shared/api/errorMessage";
import { useNavigateFn } from "@/app/navigate";
import { useDocumentTitle } from "@/app/useDocumentTitle";
import { NewPasswordFields, useNewPassword } from "./NewPasswordFields";
import { TotpEnrolment } from "./TotpEnrolment";
import { useChangePassword } from "./useSecurity";
import {
  endsSignIn,
  refetchSession,
  useLogout,
  useSession,
} from "./useSession";

function PasswordStep({ username }: { username: string }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const change = useChangePassword();
  const [temporary, setTemporary] = useState("");
  const [temporaryError, setTemporaryError] = useState<string | null>(null);
  const [nextServerError, setNextServerError] = useState<string | null>(null);
  const next = useNewPassword();
  const [error, setError] = useState<string | null>(null);

  // Checked here as well as by the server, so the person hears it before sending.
  const sameRule =
    next.password && next.password === temporary
      ? t("firstSignIn.sameAsTemporary")
      : null;
  const nextError =
    nextServerError ??
    (next.due("password") ? (next.passwordRule ?? sameRule) : null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const valid = next.submit();
    if (!valid || sameRule) return;
    try {
      await change.mutateAsync({
        current_password: temporary,
        new_password: next.password,
      });
      // The session now says the password is done: the 2FA step takes over.
      await refetchSession(qc);
    } catch (err) {
      // The session is read again by the watcher and decides what shows: no message here.
      if (endsSignIn(err)) return;
      if (
        isApiError(err) &&
        err.status === 400 &&
        err.detail === "Invalid current password"
      ) {
        setTemporaryError(t("firstSignIn.wrongTemporary"));
        return;
      }
      const { fields, rest } = splitFieldErrors(err, [
        "current_password",
        "new_password",
      ]);
      if (fields.current_password) setTemporaryError(fields.current_password);
      if (fields.new_password) setNextServerError(fields.new_password);
      if (rest.length > 0) setError(rest.map((r) => r.message).join(" "));
      else if (Object.keys(fields).length === 0) setError(errorMessage(err, t));
    }
  }

  return (
    <form onSubmit={submit} className="mt-6 flex flex-col gap-4">
      {/* Tells a password manager whose password this is, so it saves the new one there. */}
      <input
        type="text"
        className="hidden"
        autoComplete="username"
        value={username}
        readOnly
      />
      <PasswordInput
        label={t("firstSignIn.temporary")}
        autoComplete="current-password"
        value={temporary}
        onChange={(e) => {
          setTemporary(e.target.value);
          setTemporaryError(null);
        }}
        required
        error={temporaryError ?? undefined}
      />
      <NewPasswordFields
        {...next.fields}
        onPasswordChange={(v) => {
          next.fields.onPasswordChange(v);
          setNextServerError(null);
        }}
        passwordLabel={t("security.password.new")}
        confirmLabel={t("security.password.confirm")}
        passwordError={nextError ?? undefined}
        confirmError={(next.due("confirm") && next.confirmRule) || undefined}
      />
      {error && (
        <Alert tone="danger" role="alert">
          {error}
        </Alert>
      )}
      <Button type="submit" className="mt-2 w-full" loading={change.isPending}>
        {t("firstSignIn.save")}
      </Button>
    </form>
  );
}

/**
 * What a session that hasn't finished signing in sees instead of finpanel (FinishSignInGate):
 * Choose your password while it holds a temporary one, then 2FA. Opening finpanel reads the
 * session again and goes Home. When 2FA was already on (the server takes the two in either
 * order), the saved password leads straight to Open finpanel.
 */
export function FinishSignIn({ onDone }: { onDone: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const navigate = useNavigateFn();
  const logout = useLogout();
  const user = useSession().data?.user;
  const passwordDue = !!user?.must_change_password;
  // Whether this visit began with the password: the 2FA step is then "Step 2 of 2"; an
  // account that only lacks 2FA hears why finpanel asks for it now.
  const [twoSteps] = useState(passwordDue);
  // Once shown, the 2FA step stays: confirming turns 2FA on in the session at once, and the
  // recovery codes must stay on screen until they are saved.
  const totpDue = !!user && !user.totp_enabled;
  const [totpShown, setTotpShown] = useState(false);
  if (!passwordDue && totpDue && !totpShown) setTotpShown(true);
  const step = passwordDue
    ? "password"
    : totpShown || totpDue
      ? "totp"
      : "open";
  const title = t(
    step === "password"
      ? "firstSignIn.passwordTitle"
      : step === "totp"
        ? "firstSignIn.totpTitle"
        : "firstSignIn.savedTitle",
  );
  const [opening, setOpening] = useState(false);
  useDocumentTitle(title);

  // Moving on to 2FA puts focus on its title, where the new step begins.
  const heading = useRef<HTMLHeadingElement>(null);
  const firstStep = useRef(step);
  useEffect(() => {
    if (step !== firstStep.current) heading.current?.focus();
  }, [step]);

  async function open() {
    await refetchSession(qc);
    navigate({ to: "/" });
    onDone();
  }

  if (!user) return null;
  return (
    // Sign-in's own shell: rendered in place of the app, so this is the page's own <main>.
    <main className="relative flex min-h-screen flex-col items-center justify-center bg-background px-4 py-16">
      <div className="absolute right-4 top-4 flex items-center gap-2">
        <ThemeToggle compact />
        <Button
          variant="secondary"
          size="sm"
          className="max-sm:w-8 max-sm:px-0"
          icon={<LogOut aria-hidden="true" className="h-4 w-4" />}
          title={t("nav.logout")}
          onClick={() => logout.mutate()}
        >
          {/* Icon only on a phone; the hidden text still names the button. */}
          <span className="sr-only sm:not-sr-only">{t("nav.logout")}</span>
        </Button>
      </div>
      {/* Wider than sign-in's card: the QR code and the recovery codes need about 400px. */}
      <div className="flex w-full max-w-md flex-col items-center">
        <AnimatedLogo className="mb-8 h-20 sm:mb-10 sm:h-24" />
        <Card padded={false} className="w-full p-6 sm:p-8">
          <div className="flex flex-col gap-1">
            <h1
              ref={heading}
              tabIndex={-1}
              className="text-2xl font-semibold tracking-tight text-text"
            >
              {title}
            </h1>
            {(step === "password" || (step === "totp" && twoSteps)) && (
              <p className="text-sm text-text-muted">
                {step === "password"
                  ? t("firstSignIn.step1", { username: user.username })
                  : t("firstSignIn.step2")}
              </p>
            )}
          </div>
          {step === "password" ? (
            <PasswordStep username={user.username} />
          ) : step === "open" ? (
            <div className="mt-6 flex flex-col gap-4">
              <p className="text-sm text-text">
                {t("firstSignIn.totpAlreadyOn", { username: user.username })}
              </p>
              <Button
                type="button"
                className="mt-2 w-full"
                loading={opening}
                onClick={() => {
                  setOpening(true);
                  void open().finally(() => setOpening(false));
                }}
              >
                {t("firstSignIn.open")}
              </Button>
            </div>
          ) : (
            <div className="mt-6 flex flex-col gap-4">
              <p className="text-sm text-text">
                {t(
                  twoSteps
                    ? "firstSignIn.totpIntro"
                    : "firstSignIn.totpRequired",
                )}
              </p>
              <TotpEnrolment
                enabled={false}
                required
                doneLabel={t("firstSignIn.open")}
                onDone={open}
              />
            </div>
          )}
        </Card>
      </div>
    </main>
  );
}
