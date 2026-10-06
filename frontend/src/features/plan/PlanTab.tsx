import { useEffect, useId, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, CheckCircle2 } from "lucide-react";
import { AppLink } from "@/app/AppLink";
import { useLocale } from "@/features/household/useLocale";
import { useSetSetting } from "@/features/settings/useSettings";
import { errorMessage } from "@/shared/api/errorMessage";
import { add, compare, fromUnits, negate, toUnits } from "@/shared/decimal";
import { formatMoney } from "@/shared/format";
import { Alert } from "@/shared/ui/Alert";
import { Badge } from "@/shared/ui/Badge";
import { Button, buttonClass } from "@/shared/ui/Button";
import { Card, SectionHeader } from "@/shared/ui/Card";
import { Delayed } from "@/shared/ui/Delayed";
import { Input } from "@/shared/ui/Input";
import { Select } from "@/shared/ui/Select";
import { Sensitive } from "@/shared/ui/Sensitive";
import { Skeleton } from "@/shared/ui/Skeleton";
import { Table } from "@/shared/ui/Table";
import { useToast } from "@/shared/ui/Toast";
import {
  planKeys,
  usePlanSettings,
  useRemoveRole,
  useSetRole,
  type PlanAccount,
  type PlanSettings,
  type RoundingStep,
} from "./api";
import { trim2 } from "./planState";

type RoleChoice = "none" | "everyday" | "savings" | "investing";
const ROLES: RoleChoice[] = ["none", "everyday", "savings", "investing"];
const STEPS: RoundingStep[] = ["none", "1", "10", "50", "100"];

// Amounts and shares stay strings end to end: typed, checked and sent as text.
const DECIMAL = /^\d+(\.\d{1,2})?$/;

type Draft = { role: RoleChoice; buffer: string; share: string; match: string };

const isDestination = (r: RoleChoice) => r === "savings" || r === "investing";

// The API sends money at four decimals; the input shows it in cents, as it is typed.
const savedDraft = (a: PlanAccount): Draft => ({
  role: a.role ?? "none",
  buffer: a.buffer != null ? trim2(a.buffer) : "",
  share: a.share ?? "",
  match: a.match_text ?? "",
});

function isDirty(a: PlanAccount, d: Draft) {
  const s = savedDraft(a);
  if (d.role !== s.role) return true;
  if (d.role === "everyday") return d.buffer.trim() !== s.buffer;
  if (isDestination(d.role)) {
    return (
      d.share.trim() !== s.share ||
      (a.kind === "manual" && d.match.trim() !== s.match)
    );
  }
  return false;
}

/** "90.00" -> "90", "12.50" -> "12.5": a share reads as a plain percentage. */
const pct = (s: string) => (s.includes(".") ? s.replace(/\.?0+$/, "") : s);

const validShare = (s: string) =>
  DECIMAL.test(s.trim()) && compare(s.trim(), "100") <= 0;

/** What the shares would total with every unsaved edit applied. An unreadable share counts
 *  as zero until it is fixed. */
function draftTotal(accounts: PlanAccount[], drafts: Record<string, Draft>) {
  let total = 0n;
  for (const a of accounts) {
    const d = drafts[a.account_id] ?? savedDraft(a);
    if (!isDestination(d.role)) continue;
    total += validShare(d.share) ? toUnits(d.share.trim()) : 0n;
  }
  return fromUnits(total);
}

function currencySymbol(currency: string, locale: string) {
  const part = new Intl.NumberFormat(locale, {
    style: "currency",
    currency,
    currencyDisplay: "narrowSymbol",
  })
    .formatToParts(0)
    .find((p) => p.type === "currency");
  return part?.value ?? currency;
}

function Adornment({ children }: { children: ReactNode }) {
  return (
    <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-sm text-text-muted">
      {children}
    </span>
  );
}

function AccountRow({
  account,
  draft,
  base,
  locale,
  onChange,
  onReset,
}: {
  account: PlanAccount;
  draft: Draft;
  base: string;
  locale: string;
  onChange: (d: Draft) => void;
  onReset: () => void;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const nameId = useId();
  const setRole = useSetRole();
  const removeRole = useRemoveRole();
  const [fieldError, setFieldError] = useState<{
    buffer?: string;
    share?: string;
  }>({});
  const [serverError, setServerError] = useState<string | null>(null);

  // When the saved account changes (after a save, once the list is refetched) the draft
  // starts again from what is saved.
  useEffect(() => {
    onReset();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [account]);

  const dirty = isDirty(account, draft);
  const saving = setRole.isPending || removeRole.isPending;
  const edit = (patch: Partial<Draft>) => {
    setFieldError({});
    setServerError(null);
    onChange({ ...draft, ...patch });
  };

  const save = async () => {
    const errors: { buffer?: string; share?: string } = {};
    if (draft.role === "everyday" && !DECIMAL.test(draft.buffer.trim())) {
      errors.buffer = t("admin.plan.accounts.amountInvalid");
    }
    if (isDestination(draft.role) && !validShare(draft.share)) {
      errors.share = t("admin.plan.accounts.shareInvalid");
    }
    setFieldError(errors);
    if (errors.buffer || errors.share) return;
    setServerError(null);
    try {
      if (draft.role === "none") {
        await removeRole.mutateAsync(account.account_id);
      } else if (draft.role === "everyday") {
        await setRole.mutateAsync({
          accountId: account.account_id,
          body: { role: "everyday", buffer: draft.buffer.trim() },
        });
      } else {
        await setRole.mutateAsync({
          accountId: account.account_id,
          body: {
            role: draft.role,
            share: draft.share.trim(),
            ...(account.kind === "manual"
              ? { match_text: draft.match.trim() || null }
              : {}),
          },
        });
      }
      toast.push({ kind: "success", message: t("common.saved") });
    } catch (e) {
      setServerError(errorMessage(e, t));
    }
  };

  const hint = account.eligible
    ? t(`admin.plan.accounts.roleHint.${draft.role}`)
    : t("admin.plan.accounts.otherCurrency", {
        currency: account.currency,
        base,
      });

  return (
    <div
      role="group"
      aria-labelledby={nameId}
      className="flex flex-col gap-3 py-4 first:pt-0 last:pb-0"
    >
      <div className="grid grid-cols-1 items-start gap-x-4 gap-y-3 [@container(min-width:44rem)]:grid-cols-[minmax(0,1fr)_12rem_minmax(0,1.4fr)_auto]">
        <div className="flex min-w-0 flex-col gap-0.5">
          <span id={nameId} className="truncate font-medium text-text">
            {account.display_name}
          </span>
          <span className="text-sm text-text-muted">
            {t(`admin.plan.accounts.kind.${account.kind}`)} · {account.currency}{" "}
            ·{" "}
            {account.balance === null ? (
              t("plan.available.noBalance")
            ) : (
              <Sensitive>
                {formatMoney(account.balance, account.currency, locale)}
              </Sensitive>
            )}
          </span>
        </div>
        <Select
          label={t("admin.plan.accounts.role")}
          hint={hint}
          value={account.eligible ? draft.role : "none"}
          disabled={!account.eligible}
          options={ROLES.map((r) => ({
            value: r,
            label: t(`admin.plan.accounts.roles.${r}`),
          }))}
          onChange={(e) => edit({ role: e.target.value as RoleChoice })}
        />
        <div className="flex min-w-0 flex-col gap-3">
          {draft.role === "everyday" && account.eligible && (
            <Input
              label={t("admin.plan.accounts.buffer")}
              hint={t("admin.plan.accounts.bufferHint")}
              inputMode="decimal"
              // Full width, so the unit sits at the input's own right edge, not the row's.
              className="w-full pr-10"
              value={draft.buffer}
              error={fieldError.buffer}
              onChange={(e) => edit({ buffer: e.target.value })}
              endAdornment={
                <Adornment>
                  {currencySymbol(account.currency, locale)}
                </Adornment>
              }
            />
          )}
          {isDestination(draft.role) && account.eligible && (
            <Input
              label={t("admin.plan.accounts.share")}
              inputMode="decimal"
              className="w-full pr-8"
              value={draft.share}
              error={fieldError.share}
              onChange={(e) => edit({ share: e.target.value })}
              endAdornment={<Adornment>%</Adornment>}
            />
          )}
          {isDestination(draft.role) &&
            account.eligible &&
            account.kind === "manual" && (
              <Input
                label={t("admin.plan.accounts.matchText")}
                hint={t("admin.plan.accounts.matchHint")}
                value={draft.match}
                onChange={(e) => edit({ match: e.target.value })}
              />
            )}
        </div>
        <div className="flex justify-end [@container(min-width:44rem)]:pt-6">
          <Button
            variant="secondary"
            size="sm"
            disabled={!dirty}
            loading={saving}
            onClick={() => void save()}
          >
            {t("common.save")}
          </Button>
        </div>
      </div>
      {serverError && (
        <Alert tone="danger" role="alert">
          {serverError}
        </Alert>
      )}
    </div>
  );
}

function AccountsCard({
  settings,
  drafts,
  setDrafts,
  locale,
}: {
  settings: PlanSettings;
  drafts: Record<string, Draft>;
  setDrafts: (f: (d: Record<string, Draft>) => Record<string, Draft>) => void;
  locale: string;
}) {
  const { t } = useTranslation();
  return (
    <Card as="section" aria-labelledby="plan-accounts-title">
      <div className="flex flex-col gap-4 [container-type:inline-size]">
        <SectionHeader
          titleId="plan-accounts-title"
          title={t("admin.plan.accounts.title")}
          description={t("admin.plan.accounts.description", {
            currency: settings.currency,
          })}
        />
        {settings.accounts.length === 0 ? (
          <div className="flex flex-col items-start gap-2 text-sm text-text-muted">
            <p>{t("admin.plan.accounts.empty")}</p>
            <AppLink to="/admin/accounts" className="link-action">
              {t("admin.plan.accounts.goToAccounts")}
            </AppLink>
          </div>
        ) : (
          <div className="divide-y divide-border">
            {settings.accounts.map((a) => (
              <AccountRow
                key={a.account_id}
                account={a}
                draft={drafts[a.account_id] ?? savedDraft(a)}
                base={settings.currency}
                locale={locale}
                onChange={(d) =>
                  setDrafts((all) => ({ ...all, [a.account_id]: d }))
                }
                onReset={() =>
                  setDrafts((all) => {
                    if (!(a.account_id in all)) return all;
                    return Object.fromEntries(
                      Object.entries(all).filter(([id]) => id !== a.account_id),
                    );
                  })
                }
              />
            ))}
          </div>
        )}
      </div>
    </Card>
  );
}

function SharesCard({
  settings,
  drafts,
}: {
  settings: PlanSettings;
  drafts: Record<string, Draft>;
}) {
  const { t } = useTranslation();
  const total = settings.shares_total;
  const diff = compare(total, "100");
  const destinations = settings.accounts.filter(
    (a) => a.role === "savings" || a.role === "investing",
  );
  const unsaved = draftTotal(settings.accounts, drafts);
  const showUnsaved = compare(unsaved, total) !== 0;
  return (
    <Card as="section" aria-labelledby="plan-shares-title">
      <div className="flex flex-col gap-4">
        <SectionHeader
          titleId="plan-shares-title"
          title={t("admin.plan.shares.title")}
          description={t("admin.plan.shares.description")}
        />
        {destinations.length === 0 ? (
          <p className="text-sm text-text-muted">
            {t("admin.plan.shares.none")}
          </p>
        ) : (
          <>
            <div className="flex flex-col gap-1.5">
              <p className="text-3xl font-semibold tabular-nums text-text">
                {pct(total)}%
              </p>
              <p className="flex items-start gap-1.5 text-sm text-text">
                {diff === 0 ? (
                  <CheckCircle2
                    aria-hidden="true"
                    className="mt-0.5 h-4 w-4 shrink-0 text-success"
                  />
                ) : (
                  <AlertTriangle
                    aria-hidden="true"
                    className="mt-0.5 h-4 w-4 shrink-0 text-warning"
                  />
                )}
                <span>
                  {diff === 0
                    ? t("admin.plan.shares.ok")
                    : diff < 0
                      ? t("admin.plan.shares.under", {
                          left: pct(add("100", negate(total))),
                        })
                      : t("admin.plan.shares.over", {
                          over: pct(add(total, "-100")),
                        })}
                </span>
              </p>
              {showUnsaved && (
                <p className="text-sm text-text-muted">
                  {t("admin.plan.shares.unsaved", { total: pct(unsaved) })}
                </p>
              )}
            </div>
            <ul className="divide-y divide-border text-sm">
              {destinations.map((a) => (
                <li
                  key={a.account_id}
                  className="flex items-baseline justify-between gap-3 py-2 first:pt-0 last:pb-0"
                >
                  <span className="min-w-0 truncate text-text">
                    {a.display_name}
                  </span>
                  <span className="tabular-nums text-text-muted">
                    {a.share ? `${pct(a.share)}%` : "–"}
                  </span>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </Card>
  );
}

function RoundingCard({
  settings,
  locale,
}: {
  settings: PlanSettings;
  locale: string;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const setSetting = useSetSetting();
  // Shown while the change is being saved, so the select doesn't snap back first.
  const [pending, setPending] = useState<RoundingStep | null>(null);
  const [error, setError] = useState<string | undefined>();
  const label = (s: RoundingStep) =>
    s === "none"
      ? t("admin.plan.rounding.none")
      : new Intl.NumberFormat(locale, {
          style: "currency",
          currency: settings.currency,
          currencyDisplay: "narrowSymbol",
          maximumFractionDigits: 0,
        }).format(Number(s));
  const change = async (step: RoundingStep) => {
    setError(undefined);
    setPending(step);
    try {
      await setSetting.mutateAsync({ key: "plan.rounding_step", value: step });
      await qc.invalidateQueries({ queryKey: planKeys.all });
    } catch (e) {
      setError(errorMessage(e, t));
    } finally {
      setPending(null);
    }
  };
  return (
    // Not a labelled region: the Rounding select is the one thing named "Rounding" here.
    <Card as="section">
      <div className="flex flex-col gap-4">
        <SectionHeader title={t("admin.plan.rounding.title")} />
        <Select
          label={t("admin.plan.rounding.label")}
          hint={t("admin.plan.rounding.hint")}
          error={error}
          value={pending ?? settings.rounding_step}
          options={STEPS.map((s) => ({ value: s, label: label(s) }))}
          onChange={(e) => void change(e.target.value as RoundingStep)}
        />
      </div>
    </Card>
  );
}

function ExpectedCard({
  settings,
  locale,
}: {
  settings: PlanSettings;
  locale: string;
}) {
  const { t } = useTranslation();
  return (
    <Card as="section" aria-labelledby="plan-expected-title">
      <div className="flex flex-col gap-4">
        <SectionHeader
          titleId="plan-expected-title"
          title={t("admin.plan.expected.title")}
          description={t("admin.plan.expected.description")}
          actions={
            <AppLink
              to="/expenses/rules"
              className={buttonClass("ghost", "sm")}
            >
              {t("admin.plan.expected.manage")}
            </AppLink>
          }
        />
        <Table
          label={t("admin.plan.expected.title")}
          rows={settings.expectations}
          rowKey={(r) => r.rule_id}
          empty={t("admin.plan.expected.empty")}
          columns={[
            {
              key: "name",
              header: t("admin.plan.expected.name"),
              render: (r) => <span className="font-medium">{r.label}</span>,
            },
            {
              key: "kind",
              header: t("admin.plan.expected.kind"),
              render: (r) => (
                <Badge>
                  {t(
                    r.kind === "income"
                      ? "admin.plan.expected.income"
                      : "admin.plan.expected.bill",
                  )}
                </Badge>
              ),
            },
            {
              key: "estimate",
              header: t("admin.plan.expected.estimate"),
              align: "right",
              render: (r) => (
                <span className="tabular-nums">
                  <Sensitive>
                    {formatMoney(r.estimate, settings.currency, locale)}
                  </Sensitive>
                </span>
              ),
            },
            {
              key: "basedOn",
              header: t("admin.plan.expected.basedOn"),
              render: (r) =>
                r.months > 0
                  ? t("admin.plan.expected.months", { count: r.months })
                  : t("admin.plan.expected.noHistory"),
            },
          ]}
        />
      </div>
    </Card>
  );
}

export function PlanTab() {
  const { t } = useTranslation();
  // Money keeps the household's own locale.
  const locale = useLocale();
  const settings = usePlanSettings();
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});

  if (settings.isPending) {
    return (
      <Delayed>
        <Skeleton className="h-64 w-full" />
      </Delayed>
    );
  }
  if (settings.isError) {
    return (
      <Alert
        tone="danger"
        role="alert"
        title={t("plan.loadError")}
        action={
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void settings.refetch()}
          >
            {t("plan.retry")}
          </Button>
        }
      >
        {errorMessage(settings.error, t)}
      </Alert>
    );
  }
  const data = settings.data;
  return (
    <div className="grid grid-cols-1 items-start gap-6 xl:grid-cols-[minmax(0,2fr)_minmax(18rem,1fr)]">
      <div className="flex min-w-0 flex-col gap-6">
        <AccountsCard
          settings={data}
          drafts={drafts}
          setDrafts={setDrafts}
          locale={locale}
        />
      </div>
      <div className="flex min-w-0 flex-col gap-6 xl:sticky xl:top-6 xl:row-span-2">
        <SharesCard settings={data} drafts={drafts} />
        <RoundingCard settings={data} locale={locale} />
      </div>
      <div className="min-w-0 xl:col-start-1">
        <ExpectedCard settings={data} locale={locale} />
      </div>
    </div>
  );
}
