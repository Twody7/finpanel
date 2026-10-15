import { useEffect, useRef, useState, type FormEvent } from "react";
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
import { useNavigateFn } from "@/app/navigate";

export function LoginPage() {
  const { t } = useTranslation();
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
  const [error, setError] = useState<string | null>(null);
  const codeRef = useRef<HTMLInputElement>(null);
  const usernameRef = useRef<HTMLInputElement>(null);
  // Set when the person backs out of the code step, so focus lands on the username field
  // once it is back on screen (it is not mounted during the code step).
  const returning = useRef(false);
  useEffect(() => {
    if (stage === "password" && returning.current) {
      returning.current = false;
      usernameRef.current?.focus();
    }
  }, [stage]);

  /** Leave the code step for the password step, forgetting who was signing in. The
   *  half-finished pre-auth window simply expires on the server. */
  function switchAccount() {
    returning.current = true;
    setUsername("");
    setPassword("");
    setCode("");
    setError(null);
    setStage("password");
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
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
      // A rejected code is not a reason to throw the user back to the password form: only an
      // expired or missing pre-auth window (401) forces the password step again.
      if (stage === "totp") {
        setCode("");
        const expired = isApiError(err) && err.status === 401;
        if (expired) {
          setStage("password");
          setError(t("login.totpExpired"));
          return;
        }
        setError(
          isApiError(err) ? errorMessage(err, t) : t("login.totpInvalid"),
        );
        codeRef.current?.focus();
        return;
      }
      setError(errorMessage(err, t));
    }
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
          {noAccount && (
            <Alert
              tone="info"
              role="status"
              className="mt-6"
              title={t("login.noAccount")}
              action={
                <button
                  type="button"
                  className="link-action"
                  onClick={() => navigate({ to: "/setup" })}
                >
                  {t("login.createAccount")}
                </button>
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
            {stage === "password" ? (
              <>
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
              </>
            ) : (
              <>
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
                <button
                  type="button"
                  className="link-action mx-auto min-h-6"
                  onClick={switchAccount}
                >
                  {t("login.differentAccount")}
                </button>
              </>
            )}
          </form>
        </Card>
      </div>
    </main>
  );
}
