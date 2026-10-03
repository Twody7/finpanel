import { useId, useMemo, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { ZxcvbnFactory } from "@zxcvbn-ts/core";
import * as zxcvbnCommonPackage from "@zxcvbn-ts/language-common";
import * as zxcvbnEnPackage from "@zxcvbn-ts/language-en";
import { PasswordInput } from "@/shared/ui/PasswordInput";
import { Alert } from "@/shared/ui/Alert";
import { Button } from "@/shared/ui/Button";
import { Badge } from "@/shared/ui/Badge";
import { CARD, CARD_PADDING, SectionHeader } from "@/shared/ui/Card";
import { ConfirmDialog } from "@/shared/ui/ConfirmDialog";
import { Table } from "@/shared/ui/Table";
import { passwordProblem, passwordProblemKey } from "@/features/auth/password";
import { errorMessage } from "@/shared/api/errorMessage";
import { formatDate } from "@/shared/format";
import { useLocale } from "@/features/household/useLocale";
import { useToast } from "@/shared/ui/Toast";
import { useSession } from "@/features/auth/useSession";
import { TotpEnrolment } from "@/features/auth/TotpEnrolment";
import {
  useChangePassword,
  useRevokeSession,
  useSessions,
  type Session,
} from "@/features/auth/useSecurity";
import { IntegrationsForm } from "@/features/settings/IntegrationsForm";
import {
  useProbe,
  useSetSetting,
  useSettingsSchema,
  useUnsetSetting,
} from "@/features/settings/useSettings";

// Built once at module scope: see AccountStep for why this isn't constructed per-render.
const zxcvbn = new ZxcvbnFactory({
  translations: zxcvbnEnPackage.translations,
  graphs: zxcvbnCommonPackage.adjacencyGraphs,
  dictionary: {
    ...zxcvbnCommonPackage.dictionary,
    ...zxcvbnEnPackage.dictionary,
  },
});
const MIN_SCORE = 3;

const CARD_CLASS = `${CARD} ${CARD_PADDING} flex flex-col gap-4`;

function ChangePasswordForm() {
  const { t } = useTranslation();
  const toast = useToast();
  const changePassword = useChangePassword();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);

  const [touched, setTouched] = useState({ next: false, confirm: false });
  const [submitted, setSubmitted] = useState(false);
  const headingId = useId();
  const score = useMemo(() => (next ? zxcvbn.check(next).score : 0), [next]);

  // Same rules as the first-run step, reported under the field they concern, shown as soon
  // as the field is left or the form is submitted.
  const problem = passwordProblem(next);
  const nextErr = problem
    ? t(passwordProblemKey[problem])
    : score < MIN_SCORE
      ? t("setup.account.tooWeak")
      : null;
  const confirmErr = confirm !== next ? t("setup.account.mismatch") : null;
  const newError = touched.next || submitted ? nextErr : null;
  const confirmError = touched.confirm || submitted ? confirmErr : null;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitted(true);
    if (nextErr || confirmErr) return;
    try {
      await changePassword.mutateAsync({
        current_password: current,
        new_password: next,
      });
      toast.push({ kind: "success", message: t("security.password.success") });
      setCurrent("");
      setNext("");
      setConfirm("");
      setTouched({ next: false, confirm: false });
      setSubmitted(false);
    } catch (err) {
      setError(errorMessage(err, t));
    }
  }

  return (
    <section aria-labelledby={headingId} className={CARD_CLASS}>
      {/* The consequence, up front: every other device is signed out. */}
      <SectionHeader
        titleId={headingId}
        title={t("security.password.title")}
        description={t("security.password.revokesOthers")}
      />
      <form onSubmit={submit} className="flex w-full flex-col gap-4">
        <PasswordInput
          className="w-full max-w-sm"
          label={t("security.password.current")}
          autoComplete="current-password"
          value={current}
          onChange={(e) => setCurrent(e.target.value)}
          required
        />
        <PasswordInput
          className="w-full max-w-sm"
          label={t("security.password.new")}
          autoComplete="new-password"
          value={next}
          onChange={(e) => setNext(e.target.value)}
          onBlur={() => setTouched((p) => ({ ...p, next: true }))}
          required
          error={newError ?? undefined}
        />
        <PasswordInput
          className="w-full max-w-sm"
          label={t("security.password.confirm")}
          autoComplete="new-password"
          value={confirm}
          onChange={(e) => setConfirm(e.target.value)}
          onBlur={() => setTouched((p) => ({ ...p, confirm: true }))}
          required
          error={confirmError ?? undefined}
        />
        {error && (
          <Alert tone="danger" role="alert">
            {error}
          </Alert>
        )}
        <div className="flex justify-end gap-2 pt-2">
          <Button type="submit" loading={changePassword.isPending}>
            {t("common.save")}
          </Button>
        </div>
      </form>
    </section>
  );
}

function SessionsCard({ className = "" }: { className?: string }) {
  const { t } = useTranslation();
  const locale = useLocale();
  const sessions = useSessions();
  const revoke = useRevokeSession();
  const [error, setError] = useState<string | null>(null);
  // Revoking signs a device out for good; confirm before doing it.
  const [confirming, setConfirming] = useState<Session | null>(null);
  const headingId = useId();

  async function handleRevoke(id: string) {
    setError(null);
    setConfirming(null);
    try {
      await revoke.mutateAsync(id);
    } catch (err) {
      setError(errorMessage(err, t));
    }
  }

  return (
    <section
      aria-labelledby={headingId}
      className={`${CARD_CLASS} ${className}`}
    >
      <SectionHeader
        titleId={headingId}
        title={t("security.sessions.title")}
        description={t("security.sessions.description")}
      />
      {/* Pulled out to the card's padding so the first column lines up with the title. */}
      <div className="-mx-3">
        <Table<Session>
          label={t("security.sessions.title")}
          rowKey={(s) => s.id}
          columns={[
            {
              key: "agent",
              header: t("security.sessions.userAgent"),
              render: (s) => (
                <span className="flex items-center gap-2">
                  <span
                    className="max-w-xs truncate"
                    title={s.user_agent ?? t("security.sessions.unknown")}
                  >
                    {s.user_agent ?? t("security.sessions.unknown")}
                  </span>
                  {s.current && (
                    <Badge tone="info">{t("security.sessions.current")}</Badge>
                  )}
                </span>
              ),
            },
            {
              key: "ip",
              header: t("security.sessions.ip"),
              render: (s) => (
                <span className="whitespace-nowrap text-text-muted tabular-nums">
                  {s.ip ?? t("common.notAvailable")}
                </span>
              ),
            },
            {
              key: "created",
              header: t("security.sessions.created"),
              render: (s) => (
                <span className="whitespace-nowrap text-xs text-text-muted tabular-nums">
                  {formatDate(s.created_at, locale)}
                </span>
              ),
            },
            {
              key: "lastSeen",
              header: t("security.sessions.lastSeen"),
              render: (s) => (
                <span className="whitespace-nowrap text-xs text-text-muted tabular-nums">
                  {formatDate(s.last_seen_at, locale)}
                </span>
              ),
            },
            {
              key: "actions",
              header: "",
              align: "right",
              render: (s) =>
                !s.current && (
                  // Revoking signs a device out: a destructive action, so danger, and it
                  // opens the confirm dialog below rather than acting at once.
                  <Button
                    variant="danger"
                    size="sm"
                    loading={revoke.isPending && revoke.variables === s.id}
                    aria-label={t("security.sessions.revokeNamed", {
                      agent: s.user_agent ?? t("security.sessions.unknown"),
                    })}
                    onClick={() => setConfirming(s)}
                  >
                    {t("security.sessions.revoke")}
                  </Button>
                ),
            },
          ]}
          rows={sessions.data ?? []}
          loading={sessions.isPending}
          empty={t("security.sessions.empty")}
        />
      </div>
      {error && (
        <Alert tone="danger" role="alert">
          {error}
        </Alert>
      )}
      <ConfirmDialog
        open={confirming !== null}
        title={t("security.sessions.revokeTitle")}
        body={t("security.sessions.revokeWarning", {
          agent: confirming?.user_agent ?? t("security.sessions.unknown"),
        })}
        confirmLabel={t("security.sessions.revokeConfirm")}
        loading={revoke.isPending}
        onCancel={() => setConfirming(null)}
        onConfirm={() => confirming && void handleRevoke(confirming.id)}
      />
    </section>
  );
}

export function SecurityTab() {
  const { t } = useTranslation();
  const session = useSession();
  const schema = useSettingsSchema();
  const setSetting = useSetSetting();
  const unsetSetting = useUnsetSetting();
  const probe = useProbe();
  const totpId = useId();
  const retentionId = useId();

  return (
    // A grid of cards, not a stack: the password card declares one column, the 2FA and
    // retention cards nest inside the other column (so tab order still follows reading
    // order instead of the DOM being reordered into two `flex` columns), and the sessions
    // table spans both. `items-start` keeps the shorter right-hand cards from stretching
    // to match the taller password card. The split is at `2xl`: from `xl` Admin's section
    // nav takes a 200px column, leaving ~750px at 1280, too narrow for two.
    <div className="grid grid-cols-1 items-start gap-6 2xl:grid-cols-2">
      <ChangePasswordForm />
      <div className="flex flex-col gap-6">
        <section aria-labelledby={totpId} className={CARD_CLASS}>
          <SectionHeader titleId={totpId} title={t("security.totp.title")} />
          <TotpEnrolment enabled={session.data?.user.totp_enabled ?? false} />
        </section>
        <section aria-labelledby={retentionId} className={CARD_CLASS}>
          {/* The group also holds audit retention, so the card is not just "Session
              timeouts"; renderHeading={false} stops the embedded form emitting a second
              heading and a card inside this one. */}
          <SectionHeader
            titleId={retentionId}
            title={t("security.settings.title")}
            description={t("security.settings.description")}
          />
          <IntegrationsForm
            items={schema.data ?? []}
            groups={["security"]}
            renderHeading={false}
            fieldLayout="inline"
            onSave={(key, value) => setSetting.mutateAsync({ key, value })}
            onClear={(key) => unsetSetting.mutateAsync(key)}
            onProbe={(group) => probe.mutateAsync(group)}
          />
        </section>
      </div>
      <SessionsCard className="2xl:col-span-2" />
    </div>
  );
}
