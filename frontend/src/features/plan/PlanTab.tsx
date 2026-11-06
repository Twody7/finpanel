import { useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, CheckCircle2, Pencil, Plus } from "lucide-react";
import { AppLink } from "@/app/AppLink";
import { scheduleParts } from "@/features/expenses/rules/schedule";
import { useLocale } from "@/features/household/useLocale";
import { useSetSetting } from "@/features/settings/useSettings";
import { errorMessage } from "@/shared/api/errorMessage";
import { compare } from "@/shared/decimal";
import { displayLocale, formatMoney } from "@/shared/format";
import { Alert } from "@/shared/ui/Alert";
import { Badge } from "@/shared/ui/Badge";
import { Button } from "@/shared/ui/Button";
import { Card, SectionHeader } from "@/shared/ui/Card";
import { Delayed } from "@/shared/ui/Delayed";
import { IconButton } from "@/shared/ui/IconButton";
import { Select } from "@/shared/ui/Select";
import { Sensitive } from "@/shared/ui/Sensitive";
import { Skeleton } from "@/shared/ui/Skeleton";
import { Table } from "@/shared/ui/Table";
import {
  planKeys,
  usePlanSettings,
  type PlanSettings,
  type RoundingStep,
} from "./api";
import {
  draftTotal,
  hasRole,
  isDirty,
  pct,
  savedDraft,
  shareGap,
  type Draft,
  type RoledAccount,
} from "./roleDraft";
import { RoleReadout } from "./RoleReadout";
import { RoleValueFields } from "./RoleValueFields";
import { useRoleDraftSave } from "./useRoleDraftSave";
import { lineName } from "./lineName";
import { RecurringBillDialog, type Expectation } from "./RecurringBillDialog";

const STEPS: RoundingStep[] = ["none", "1", "10", "50", "100"];

function AccountRow({
  account,
  draft,
  locale,
  onChange,
  onReset,
}: {
  account: RoledAccount;
  draft: Draft;
  locale: string;
  onChange: (d: Draft) => void;
  onReset: () => void;
}) {
  const { t } = useTranslation();
  const nameId = useId();
  const { fieldError, serverError, pending, edit, save } = useRoleDraftSave(
    account,
    draft,
    onChange,
  );

  // When the saved account changes (after a save, once the list is refetched) the draft
  // starts again from what is saved.
  useEffect(() => {
    onReset();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [account]);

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
        <RoleReadout account={account} />
        <RoleValueFields
          account={account}
          draft={draft}
          locale={locale}
          fieldError={fieldError}
          onChange={edit}
        />
        <div className="flex justify-end [@container(min-width:44rem)]:pt-6">
          <Button
            variant="secondary"
            size="sm"
            disabled={!isDirty(account, draft)}
            loading={pending}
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
  // Only accounts in the routine are edited here; roles are chosen on the Accounts tab. An
  // account in another currency can't take part, so it counts as one of the others.
  const listed = settings.accounts.filter(
    (a): a is RoledAccount => hasRole(a) && a.eligible,
  );
  const others = settings.accounts.length - listed.length;
  const goToAccounts = (
    <AppLink to="/admin/accounts" className="link text-sm">
      {t("admin.plan.accounts.goToAccounts")}
    </AppLink>
  );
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
        {listed.length === 0 ? (
          <div className="flex flex-col items-start gap-2 text-sm text-text-muted">
            <p>
              {settings.accounts.length === 0
                ? t("admin.plan.accounts.empty")
                : settings.accounts.some(hasRole)
                  ? // Roles exist, but only on accounts in another currency.
                    t("admin.plan.accounts.noRolesInCurrency", {
                      currency: settings.currency,
                    })
                  : t("admin.plan.accounts.noRoles")}
            </p>
            {goToAccounts}
          </div>
        ) : (
          <>
            <div className="divide-y divide-border">
              {listed.map((a) => (
                <AccountRow
                  key={a.account_id}
                  account={a}
                  draft={drafts[a.account_id] ?? savedDraft(a)}
                  locale={locale}
                  onChange={(d) =>
                    setDrafts((all) => ({ ...all, [a.account_id]: d }))
                  }
                  onReset={() =>
                    setDrafts((all) => {
                      if (!(a.account_id in all)) return all;
                      return Object.fromEntries(
                        Object.entries(all).filter(
                          ([id]) => id !== a.account_id,
                        ),
                      );
                    })
                  }
                />
              ))}
            </div>
            {others > 0 && (
              <p className="border-t border-border pt-4 text-sm text-text-muted">
                {t("admin.plan.accounts.notInRoutine", { count: others })}{" "}
                {goToAccounts}
              </p>
            )}
          </>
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
  // Only accounts in the plan's currency take part in the split, so only their shares count
  // (the settings' own shares_total also counts the others).
  const destinations = settings.accounts.filter(
    (a) => a.eligible && (a.role === "savings" || a.role === "investing"),
  );
  const total = draftTotal(destinations, {});
  const gap = shareGap(total);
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
                {gap.kind === "full" ? (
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
                  {gap.kind === "full"
                    ? t("admin.plan.shares.ok")
                    : gap.kind === "left"
                      ? t("admin.plan.shares.under", { left: gap.value })
                      : t("admin.plan.shares.over", { over: gap.value })}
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

const BASIS_KEY = {
  last_payment: "admin.plan.expected.lastPayment",
  entered: "admin.plan.expected.entered",
  none: "admin.plan.expected.noHistory",
} as const;

function ExpectedCard({
  settings,
  locale,
}: {
  settings: PlanSettings;
  locale: string;
}) {
  const { t, i18n } = useTranslation();
  // Month names follow the display language, money keeps the household's locale.
  const words = displayLocale(i18n.language, locale);
  // A bill being edited, or "new" while one is being added.
  const [editing, setEditing] = useState<Expectation | "new" | null>(null);
  return (
    <Card as="section" aria-labelledby="plan-expected-title">
      <div className="flex flex-col gap-4">
        <SectionHeader
          titleId="plan-expected-title"
          title={t("admin.plan.expected.title")}
          description={t("admin.plan.expected.description")}
          actions={
            <>
              <AppLink to="/expenses/rules" className="link text-sm">
                {t("admin.plan.expected.manage")}
              </AppLink>
              <Button
                variant="secondary"
                size="sm"
                icon={<Plus aria-hidden="true" className="h-4 w-4" />}
                onClick={() => setEditing("new")}
              >
                {t("admin.plan.expected.add")}
              </Button>
            </>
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
              render: (r) => (
                <>
                  <span className="font-medium">{lineName(r, locale, t)}</span>
                  {r.planned && (
                    <div className="mt-1">
                      <Badge tone="warning">
                        {t("admin.plan.expected.noPayment")}
                      </Badge>
                    </div>
                  )}
                </>
              ),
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
              key: "when",
              header: t("admin.plan.expected.when"),
              render: (r) => {
                const { frequency, months } = scheduleParts(
                  r.schedule,
                  words,
                  t,
                );
                return (
                  <div
                    className={
                      r.schedule.frequency === "custom"
                        ? "leading-snug"
                        : "whitespace-nowrap"
                    }
                  >
                    <div className="text-sm text-text">{frequency}</div>
                    {months && (
                      <div className="text-xs text-text-muted">{months}</div>
                    )}
                  </div>
                );
              },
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
              render: (r) => (
                <span className="text-text-muted">
                  {r.basis === "average"
                    ? t("admin.plan.expected.months", { count: r.months })
                    : t(BASIS_KEY[r.basis])}
                </span>
              ),
            },
            {
              key: "actions",
              header: "",
              render: (r) =>
                r.kind === "bill" ? (
                  <IconButton
                    size="sm"
                    label={t("admin.plan.expected.edit", {
                      name: lineName(r, locale, t),
                    })}
                    onClick={() => setEditing(r)}
                    icon={<Pencil aria-hidden="true" className="h-4 w-4" />}
                  />
                ) : null,
            },
          ]}
        />
      </div>
      <RecurringBillDialog
        open={editing !== null}
        bill={editing === "new" || editing === null ? undefined : editing}
        currency={settings.currency}
        onClose={() => setEditing(null)}
      />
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
