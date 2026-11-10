import { Fragment, useEffect, useRef, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { Alert } from "@/shared/ui/Alert";
import { Button } from "@/shared/ui/Button";
import { Card } from "@/shared/ui/Card";
import { Input } from "@/shared/ui/Input";
import { AnimatedLogo } from "@/shared/ui/AnimatedLogo";
import { PasswordInput } from "@/shared/ui/PasswordInput";
import { ThemeToggle } from "@/shared/ui/ThemeToggle";
import { isApiError } from "@/shared/api/errors";
import { errorMessage } from "@/shared/api/errorMessage";
import { useLogin, useSetupStatus, useTotpLogin } from "./useSession";
import { formatLockedUntil } from "./lockedUntil";
import { AppLink } from "@/app/AppLink";
import { useNavigateFn } from "@/app/navigate";
import { useDocumentTitle } from "@/app/useDocumentTitle";

/** `restored`: arrived from the restarting page after a restore (`/login?restored=1`).
 *  `expired`: a first sign-in ran past its 7 days and its session ended (`/login?expired=1`). */
export function LoginPage({
  restored = false,
  expired = false,
}: {
  restored?: boolean;
  expired?: boolean;
}) {
  const { t } = useTranslation();
  // Its own tab title: after a sign-out or a restore the last page's would stay.
  useDocumentTitle(t("login.title"));
  const navigate = useNavigateFn();
  const login = useLogin();
  const totp = useTotpLogin();
  // After `reset-account` (or on a fresh install) there is nothing to sign in to: say so and
  // point at the wizard instead of letting every attempt fail with "invalid credentials".
  const noAccount = useSetupStatus().data?.needs_bootstrap === true;
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [stage, setStage] = useState<"password" | "totp">("password");
  const [error, setError] = useState<string | null>(
    expired ? t("login.setupExpired") : null,
  );
  const codeRef = useRef<HTMLInputElement>(null);
  const usernameRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  // Set when the person leaves the code step, so focus lands on the field to fill next once
  // it is back on screen (neither is mounted during the code step): the username after
  // "Use a different account", the password when the same person has to sign in again.
  const returning = useRef<"username" | "password" | null>(null);
  useEffect(() => {
    if (stage === "password" && returning.current) {
      const field =
        returning.current === "username" ? usernameRef : passwordRef;
      returning.current = null;
      field.current?.focus();
    }
  }, [stage]);
  // A lock this page was told about. The password step answers a locked account like a
  // wrong password (it never says whether a username exists), and every attempt during the
  // lock counts towards the next, longer one: while it holds, the page says so for that
  // account and sends nothing.
  const lock = useRef<{ username: string; until: string } | null>(null);

  /** Leave the code step for the password step, forgetting who was signing in. The
   *  half-finished pre-auth window simply expires on the server. */
  function switchAccount() {
    returning.current = "username";
    setUsername("");
    setPassword("");
    setCode("");
    setError(null);
    setStage("password");
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (stage === "password") {
      const held = heldLock();
      if (held) {
        setError(held);
        return;
      }
    }
    setError(null);
    try {
      if (stage === "password") {
        const r = await login.mutateAsync({ username, password });
        if (r.status === "totp_required") setStage("totp");
        else navigate({ to: "/" });
      } else {
        await totp.mutateAsync(code);
        navigate({ to: "/" });
      }
    } catch (err) {
      // A first sign-in left unfinished past its 7 days: only someone else can help.
      const expiredNow =
        isApiError(err) && err.type === "sign-in-expired"
          ? t("login.setupExpired")
          : null;
      const locked = lockedMessage(err);
      if (stage === "totp") {
        setCode("");
        // The server spends the pre-auth window on every attempt it looks at, so a refused
        // code, an expired window and a lock all mean signing in again. Anything else (the
        // rate limit, an outage) never reached the code: stay and let the person retry.
        const restart =
          expiredNow ??
          locked ??
          (isApiError(err) && err.type === "totp-invalid"
            ? t("login.totpInvalid")
            : isApiError(err) && err.status === 401
              ? t("login.totpExpired")
              : null);
        if (restart) {
          setPassword("");
          returning.current = "password";
          setStage("password");
          setError(restart);
          return;
        }
        setError(errorMessage(err, t));
        codeRef.current?.focus();
        return;
      }
      setError(expiredNow ?? locked ?? errorMessage(err, t));
    }
  }

  /** The lock message for an account-locked answer, remembering it for `stillLocked`. */
  function lockedMessage(err: unknown): string | null {
    if (!isApiError(err) || err.type !== "account-locked") return null;
    const until = err.extensions.locked_until;
    // An unreadable time still leaves the server's own words, never an empty alert.
    if (typeof until !== "string" || Number.isNaN(Date.parse(until)))
      return err.detail || err.title || t("login.lockedNoTime");
    lock.current = { username: username.trim().toLowerCase(), until };
    return t("login.locked", { time: formatLockedUntil(until) });
  }

  /** The lock message while a lock this page was told about holds for this username. */
  function heldLock(): string | null {
    const known = lock.current;
    if (
      !known ||
      known.username !== username.trim().toLowerCase() ||
      Date.parse(known.until) <= Date.now()
    )
      return null;
    return t("login.locked", { time: formatLockedUntil(known.until) });
  }

  return (
    // Rendered outside Layout, so this is the page's own <main> and its own theme control.
    <main className="relative flex min-h-screen flex-col items-center justify-center bg-background px-4 py-16">
      <div className="absolute right-4 top-4">
        <ThemeToggle compact />
      </div>
      <div className="flex w-full max-w-sm flex-col items-center">
        {/* The artwork carries its own clear space. Sized to be the page's anchor, not an
            afterthought; the wrapper reserves its box so the build-in animation shifts nothing. */}
        <AnimatedLogo
          loop
          className="mb-8 h-24 sm:mb-10 sm:h-28 lg:h-36 3xl:mb-12 3xl:h-44"
        />
        <Card padded={false} className="w-full p-6 sm:p-8">
          <div className="flex flex-col gap-1">
            <h1 className="text-2xl font-semibold tracking-tight text-text">
              {t("login.title")}
            </h1>
            <p className="text-sm text-text-muted">
              {t(stage === "password" ? "login.intro" : "login.totpIntro")}
            </p>
          </div>
          {/* On a new machine, says which login to use: the backup's. And, on the page that
              stays until sign-in (the restarting one may pass in seconds), what to do about
              the old machine. */}
          {restored && !noAccount && (
            <Alert tone="success" role="status" className="mt-6">
              <p>{t("login.restored")}</p>
              <p className="mt-2">{t("restarting.oldMachine")}</p>
            </Alert>
          )}
          {noAccount && (
            <Alert
              tone="info"
              role="status"
              className="mt-6"
              title={t("login.noAccount")}
              action={
                <AppLink to="/setup" className="link">
                  {t("login.createAccount")}
                </AppLink>
              }
            />
          )}
          <form onSubmit={submit} className="mt-6 flex flex-col gap-4">
            {/* Above the fields, where the eye lands first after a failed attempt. */}
            {error && (
              <Alert tone="danger" role="alert">
                {error}
              </Alert>
            )}
            {/* Keyed, so each step makes its own fields: unkeyed, the username's input was
                reused for the code (both come first), and autoFocus, which acts only when an
                input is created, never put the cursor there. */}
            {stage === "password" ? (
              <Fragment key="password">
                <Input
                  ref={usernameRef}
                  label={t("login.username")}
                  type="text"
                  autoComplete="username"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  required
                />
                <PasswordInput
                  ref={passwordRef}
                  label={t("login.password")}
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                />
                <Button
                  type="submit"
                  className="mt-2 w-full"
                  loading={login.isPending}
                >
                  {t("login.submit")}
                </Button>
              </Fragment>
            ) : (
              <Fragment key="totp">
                <Input
                  ref={codeRef}
                  label={t("login.totp")}
                  // Text, not numeric: the hint invites a recovery code, which has letters, and a
                  // numeric keypad on a phone cannot type one.
                  inputMode="text"
                  autoComplete="one-time-code"
                  hint={t("login.totpHint")}
                  className="font-mono tracking-widest"
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  required
                  autoFocus
                />
                <Button
                  type="submit"
                  className="mt-2 w-full"
                  loading={totp.isPending}
                >
                  {t("login.verify")}
                </Button>
                <Button
                  variant="secondary"
                  className="w-full"
                  onClick={switchAccount}
                >
                  {t("login.differentAccount")}
                </Button>
              </Fragment>
            )}
          </form>
        </Card>
      </div>
    </main>
  );
}
