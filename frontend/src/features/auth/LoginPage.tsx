import { useRef, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/shared/ui/Button";
import { Input } from "@/shared/ui/Input";
import { PasswordInput } from "@/shared/ui/PasswordInput";
import { isApiError } from "@/shared/api/errors";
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
          isApiError(err) ? err.detail || err.title : t("login.totpInvalid"),
        );
        codeRef.current?.focus();
        return;
      }
      setError(isApiError(err) ? err.detail || err.title : t("common.error"));
    }
  }

  return (
    <main className="mx-auto mt-24 max-w-sm rounded-lg bg-surface-muted p-6">
      <h1 className="mb-4 text-xl font-semibold">{t("login.title")}</h1>
      {noAccount && (
        <p role="status" className="mb-4 text-sm">
          {t("login.noAccount")}{" "}
          <button
            type="button"
            className="underline"
            onClick={() => navigate({ to: "/setup" })}
          >
            {t("login.createAccount")}
          </button>
        </p>
      )}
      <form onSubmit={submit} className="flex flex-col gap-3">
        {stage === "password" ? (
          <>
            <Input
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
            <Button type="submit" loading={login.isPending}>
              {t("login.submit")}
            </Button>
          </>
        ) : (
          <>
            <Input
              ref={codeRef}
              label={t("login.totp")}
              inputMode="numeric"
              autoComplete="one-time-code"
              hint={t("login.totpHint")}
              value={code}
              onChange={(e) => setCode(e.target.value)}
              required
              autoFocus
            />
            <Button type="submit" loading={totp.isPending}>
              {t("login.verify")}
            </Button>
          </>
        )}
        {error && (
          <p role="alert" className="text-sm text-negative">
            {error}
          </p>
        )}
      </form>
    </main>
  );
}
