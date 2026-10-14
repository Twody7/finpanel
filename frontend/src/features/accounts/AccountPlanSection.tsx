import { useTranslation } from "react-i18next";
import { usePlanSettings } from "@/features/plan/api";
import { RoleEditor } from "@/features/plan/RoleEditor";
import { othersShareTotal } from "@/features/plan/roleDraft";
import { errorMessage } from "@/shared/api/errorMessage";
import { Alert } from "@/shared/ui/Alert";
import { Button } from "@/shared/ui/Button";
import { Skeleton } from "@/shared/ui/Skeleton";
import { Switch } from "@/shared/ui/Switch";
import { useAccountMutations, useAccounts, type Account } from "./useAccounts";

/**
 * What an account does in the monthly plan, and whether its entries show in Expenses: one
 * place for both on the Accounts tab. The role uses the plan's own endpoints (so Admin →
 * Monthly plan stays in step); the switch is the account's `in_expenses`, which a new role
 * also sets, so it sits under Save role and flips there. "In totals" (balances, net worth)
 * is a different switch, on the row.
 */
export function AccountPlanSection({ account }: { account: Account }) {
  const { t } = useTranslation();
  const settings = usePlanSettings();
  const { update } = useAccountMutations();
  // The list's copy, not the one the dialog opened with: a role change can flip the switch.
  const live = useAccounts().data?.find((a) => a.id === account.id) ?? account;
  const plan = settings.data?.accounts.find((a) => a.account_id === account.id);

  let role = null;
  if (settings.isPending) {
    role = (
      <div aria-hidden="true" className="flex flex-col gap-1.5">
        <Skeleton className="h-4 w-12" />
        <Skeleton className="h-10 w-full" />
      </div>
    );
  } else if (settings.isError) {
    role = (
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
    );
  } else if (plan) {
    // Not listed (an archived or unknown account): no role to choose, only the switch.
    role = (
      <RoleEditor
        account={plan}
        base={settings.data.currency}
        othersTotal={othersShareTotal(settings.data.accounts, account.id)}
      />
    );
  }

  return (
    <>
      {role}
      <Switch
        checked={live.in_expenses}
        label={t("accounts.inExpenses.label")}
        description={t("accounts.inExpenses.hint")}
        disabled={update.isPending}
        onChange={(next) =>
          update.mutate({ id: account.id, patch: { in_expenses: next } })
        }
      />
    </>
  );
}
