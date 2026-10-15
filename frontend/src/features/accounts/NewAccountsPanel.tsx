import { useEffect, useId, useRef, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { usePlanSettings } from "@/features/plan/api";
import { errorMessage } from "@/shared/api/errorMessage";
import { Alert } from "@/shared/ui/Alert";
import { Button } from "@/shared/ui/Button";
import { Card, SectionHeader } from "@/shared/ui/Card";
import { Skeleton } from "@/shared/ui/Skeleton";
import { Switch } from "@/shared/ui/Switch";
import { AccountNameField } from "./AccountNameField";
import { AccountRoleSelect } from "./AccountRoleSelect";
import { bankName, isRenamed } from "./names";
import { useRoleBusy } from "./roleWrites";
import { useAccountMutations, useAccounts, type Account } from "./useAccounts";

// One row's grid: Name, Role, Show in Expenses. Stacked below 40rem of the panel's own width.
// Side by side, the cells line up by their top: Name and Role each have a label above and a
// hint below, and the switch drops by a label's height (20px line + 6px gap) plus half the
// 40px control less half its own 24px, so it sits level with the two fields.
const ROW =
  "grid grid-cols-1 items-start gap-x-4 gap-y-3 py-4 first:pt-0 last:pb-0 [@container(min-width:40rem)]:grid-cols-[minmax(0,1fr)_14rem_auto]";
const SWITCH_CELL =
  "justify-self-start [@container(min-width:40rem)]:justify-self-end [@container(min-width:40rem)]:pt-[2.125rem]";

type PlanSettingsQuery = ReturnType<typeof usePlanSettings>;

/**
 * Right after accounts are added (by hand, or by a bank connection): each one's name, its
 * monthly-plan role and Show in Expenses, without leaving the tab. The name saves on leaving
 * its field, the other two on change; a buffer or share is set in Admin → Monthly plan. Every
 * account starts at "Not in the routine": nothing is guessed. Never blocking: the list stays
 * usable below, rows stay put once saved, and Done (or leaving the tab) puts it away.
 *
 * Its heading takes focus whenever `focusRequest` changes (a manual add), once the panel
 * shows; after a bank return the "Connected to …" message above keeps it.
 */
export function NewAccountsPanel({
  accountIds,
  onDone,
  focusRequest = 0,
}: {
  accountIds: string[];
  onDone: () => void;
  focusRequest?: number;
}) {
  const { t } = useTranslation();
  const titleId = useId();
  const settings = usePlanSettings();
  const all = useAccounts().data;
  // In the order offered: one added later in the visit joins at the end.
  const byId = new Map((all ?? []).map((a) => [a.id, a]));
  const accounts = accountIds.flatMap((id) => byId.get(id) ?? []);
  const shown = accounts.length > 0;

  const focused = useRef(0);
  useEffect(() => {
    if (!shown || focusRequest === focused.current) return;
    focused.current = focusRequest;
    // A tick later, so it lands after the Add dialog has given focus back to its opener.
    setTimeout(() => document.getElementById(titleId)?.focus(), 0);
  }, [shown, focusRequest, titleId]);

  if (!shown) return null;
  return (
    <Card
      as="section"
      aria-labelledby={titleId}
      className="flex flex-col gap-4"
    >
      <SectionHeader
        as="h3"
        titleId={titleId}
        headingTabIndex={-1}
        title={t("accounts.newRoles.title", { count: accounts.length })}
        description={t("accounts.newRoles.description")}
      />
      {settings.isError && (
        <Alert
          tone="danger"
          role="alert"
          action={
            <Button
              variant="secondary"
              size="sm"
              loading={settings.isFetching}
              onClick={() => void settings.refetch()}
            >
              {t("plan.retry")}
            </Button>
          }
        >
          {errorMessage(settings.error, t)}
        </Alert>
      )}
      <div className="divide-y divide-border [container-type:inline-size]">
        {accounts.map((a) => (
          <NewAccountRow key={a.id} account={a} settings={settings} />
        ))}
      </div>
      <div className="flex justify-end">
        <Button variant="secondary" onClick={onDone}>
          {t("accounts.newRoles.done")}
        </Button>
      </div>
    </Card>
  );
}

function NewAccountRow({
  account,
  settings,
}: {
  account: Account;
  settings: PlanSettingsQuery;
}) {
  const { t } = useTranslation();
  const { update } = useAccountMutations();
  const plan = settings.data?.accounts.find((a) => a.account_id === account.id);
  const roleBusy = useRoleBusy(account.id);

  let role: ReactNode = null;
  if (plan) {
    role = <AccountRoleSelect layout="row" plan={plan} />;
  } else if (settings.isPending || (settings.isFetching && !settings.isError)) {
    // Still loading, or refetching to list an account that was just added.
    role = <Skeleton className="h-10 w-full" />;
  } else {
    // The plan can't be read (the panel says so once) or doesn't list it: no role to choose,
    // but the cell keeps its place so the switch stays in its column.
    role = <div aria-hidden="true" />;
  }

  return (
    // Named by the saved name: the field below holds what is being typed.
    <div role="group" aria-label={account.display_name} className={ROW}>
      {/* Which account this is goes in the field's hint. "Use the bank’s name" stays in the
          account's settings: here a new account still has the bank's name. */}
      <AccountNameField
        account={account}
        offerBankName={false}
        hint={[
          isRenamed(account)
            ? t("accounts.bankName", { name: bankName(account) })
            : null,
          account.iban_tail ? `••••${account.iban_tail}` : null,
          account.currency,
        ]
          .filter(Boolean)
          .join(" · ")}
      />
      {role}
      <div className={SWITCH_CELL}>
        <Switch
          // The panel's description says what it does; the row only names it.
          checked={account.in_expenses}
          label={t("accounts.inExpenses.label")}
          disabled={update.isPending}
          // Waits while the row's role saves: the role sets it too.
          held={roleBusy}
          onChange={(next) =>
            update.mutate({ id: account.id, patch: { in_expenses: next } })
          }
        />
      </div>
    </div>
  );
}
