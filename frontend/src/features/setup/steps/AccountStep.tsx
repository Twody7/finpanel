import { useMemo, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { ZxcvbnFactory } from "@zxcvbn-ts/core";
import * as zxcvbnCommonPackage from "@zxcvbn-ts/language-common";
import * as zxcvbnEnPackage from "@zxcvbn-ts/language-en";
import { Input } from "@/shared/ui/Input";
import { Button } from "@/shared/ui/Button";
import { isApiError } from "@/shared/api/errors";
import { useBootstrap } from "@/features/household/useHousehold";
import { TotpEnrolment } from "@/features/auth/TotpEnrolment";

// Built once at module scope: loading the dictionaries and constructing the matcher is
// relatively expensive, and the options never change between renders.
const zxcvbn = new ZxcvbnFactory({
  translations: zxcvbnEnPackage.translations,
  graphs: zxcvbnCommonPackage.adjacencyGraphs,
  dictionary: {
    ...zxcvbnCommonPackage.dictionary,
    ...zxcvbnEnPackage.dictionary,
  },
});

const MIN_SCORE = 3;

type Props = { onDone: () => void };

export function AccountStep({ onDone }: Props) {
  const { t } = useTranslation();
  const bootstrap = useBootstrap();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [bootstrapToken, setBootstrapToken] = useState("");
  const [needsToken, setNeedsToken] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [bootstrapped, setBootstrapped] = useState(false);

  const score = useMemo(
    () => (password ? zxcvbn.check(password).score : 0),
    [password],
  );
  const tooWeak = password.length > 0 && score < MIN_SCORE;
  const mismatch = confirm.length > 0 && confirm !== password;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (tooWeak || mismatch) return;
    try {
      await bootstrap.mutateAsync({
        username,
        password,
        ...(needsToken ? { bootstrap_token: bootstrapToken } : {}),
      });
      setBootstrapped(true);
    } catch (err) {
      if (isApiError(err) && err.status === 403 && err.type === "forbidden") {
        setNeedsToken(true);
        setError(t("setup.account.tokenRequired"));
      } else {
        setError(isApiError(err) ? err.detail || err.title : t("common.error"));
      }
    }
  }

  if (bootstrapped) {
    return (
      <div className="flex flex-col gap-4">
        <h2 className="text-lg font-semibold">{t("setup.account.title")}</h2>
        <details className="rounded border border-text-muted/20 p-3">
          <summary className="cursor-pointer text-sm font-medium">
            {t("setup.account.totpPrompt")}
          </summary>
          <div className="mt-3">
            <TotpEnrolment enabled={false} />
          </div>
        </details>
        <Button type="button" onClick={onDone}>
          {t("setup.account.continue")}
        </Button>
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <h2 className="text-lg font-semibold">{t("setup.account.title")}</h2>
      <p className="text-sm text-text-muted">{t("setup.account.intro")}</p>
      <Input
        label={t("setup.account.username")}
        type="text"
        autoComplete="username"
        value={username}
        onChange={(e) => setUsername(e.target.value)}
        required
      />
      <div className="flex flex-col gap-1">
        <Input
          label={t("setup.account.password")}
          type="password"
          autoComplete="new-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          required
          error={tooWeak ? t("setup.account.tooWeak") : undefined}
        />
        <div
          aria-hidden="true"
          className="flex gap-1"
          data-testid="password-strength"
        >
          {[0, 1, 2, 3].map((i) => (
            <span
              key={i}
              className={`h-1 flex-1 rounded ${
                i < score
                  ? score >= MIN_SCORE
                    ? "bg-positive"
                    : "bg-warning"
                  : "bg-surface-muted"
              }`}
            />
          ))}
        </div>
      </div>
      <Input
        label={t("setup.account.confirmPassword")}
        type="password"
        autoComplete="new-password"
        value={confirm}
        onChange={(e) => setConfirm(e.target.value)}
        required
        error={mismatch ? t("setup.account.mismatch") : undefined}
      />
      {needsToken && (
        <Input
          label={t("setup.account.bootstrapToken")}
          value={bootstrapToken}
          onChange={(e) => setBootstrapToken(e.target.value)}
          required
        />
      )}
      {error && (
        <p role="alert" className="text-sm text-negative">
          {error}
        </p>
      )}
      <Button type="submit" loading={bootstrap.isPending}>
        {t("setup.account.submit")}
      </Button>
    </form>
  );
}
