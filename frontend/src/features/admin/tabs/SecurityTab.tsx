import { useId, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { PasswordInput } from "@/shared/ui/PasswordInput";
import { Alert } from "@/shared/ui/Alert";
import { Button } from "@/shared/ui/Button";
import { Badge } from "@/shared/ui/Badge";
import { CARD, CARD_PADDING, SectionHeader, CardRow } from "@/shared/ui/Card";
import { ConfirmDialog } from "@/shared/ui/ConfirmDialog";
import { Table } from "@/shared/ui/Table";
import {
  NewPasswordFields,
  useNewPassword,
} from "@/features/auth/NewPasswordFields";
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

const CARD_CLASS = `${CARD} ${CARD_PADDING} flex flex-col gap-4`;

function ChangePasswordForm() {
  const { t } = useTranslation();
  const toast = useToast();
  const changePassword = useChangePassword();
  const [current, setCurrent] = useState("");
  const next = useNewPassword();
  const [error, setError] = useState<string | null>(null);
  const headingId = useId();

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    // Same rules as the first-run step, reported under the field they concern, shown as
    // soon as the field is left or the form is submitted.
    if (!next.submit()) return;
    try {
      await changePassword.mutateAsync({
        current_password: current,
        new_password: next.password,
      });
      toast.push({ kind: "success", message: t("security.password.success") });
      setCurrent("");
      next.reset();
    } catch (err) {
      setError(errorMessage(err, t));
    } finally {
      // The form stays on screen: let go of the passwords the mutation kept.
      changePassword.reset();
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
      {/* Fills the card, so the Save sits in its bottom-right corner when the row stretches. */}
      <form onSubmit={submit} className="flex w-full flex-1 flex-col gap-4">
        <PasswordInput
          className="w-full max-w-sm"
          label={t("security.password.current")}
          autoComplete="current-password"
          value={current}
          onChange={(e) => setCurrent(e.target.value)}
          required
        />
        {/* The new password (with its strength meter) and its confirmation side by side:
            one pair, one line. `items-start` keeps the confirmation level with the new
            password rather than stretched beside its meter. */}
        <div className="grid max-w-2xl grid-cols-1 items-start gap-4 sm:grid-cols-2">
          <NewPasswordFields
            {...next.fields}
            inputClassName="w-full"
            passwordLabel={t("security.password.new")}
            confirmLabel={t("security.password.confirm")}
            passwordError={
              (next.due("password") && next.passwordRule) || undefined
            }
            confirmError={
              (next.due("confirm") && next.confirmRule) || undefined
            }
          />
        </div>
        {error && (
          <Alert tone="danger" role="alert">
            {error}
          </Alert>
        )}
        <div className="mt-auto flex justify-end gap-2 pt-2">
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
    // Password beside two-factor (the two things a person changes about signing in), then
    // the sessions, then the timeouts and retention, each across the full width. The split
    // is at `2xl`: from `xl` Admin's section nav leaves ~750px at 1280, too narrow for two.
    <CardRow from="2xl">
      <ChangePasswordForm />
      <section aria-labelledby={totpId} className={CARD_CLASS}>
        <SectionHeader titleId={totpId} title={t("security.totp.title")} />
        <TotpEnrolment enabled={session.data?.user.totp_enabled ?? false} />
      </section>
      <SessionsCard className="2xl:col-span-2" />
      <section
        aria-labelledby={retentionId}
        className={`${CARD_CLASS} 2xl:col-span-2`}
      >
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
    </CardRow>
  );
}
