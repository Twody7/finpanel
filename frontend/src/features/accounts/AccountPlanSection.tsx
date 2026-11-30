import { useTranslation } from "react-i18next";
import { AppLink } from "@/app/AppLink";
import { useTrackerName } from "@/features/trackers/api";
import { usePlanSettings } from "@/features/plan/api";
import { errorMessage } from "@/shared/api/errorMessage";
import { Alert } from "@/shared/ui/Alert";
import { Button } from "@/shared/ui/Button";
import { Skeleton } from "@/shared/ui/Skeleton";
import { Switch } from "@/shared/ui/Switch";
import { AccountRoleSelect } from "./AccountRoleSelect";
import { useRoleBusy } from "./roleWrites";
import { useAccountMutations, useAccounts, type Account } from "./useAccounts";

/**
 * What an account does in the monthly plan, and whether its entries show in Expenses: the two
 * account-setup choices, and only those (its buffer or share is set in Admin → Monthly plan).
 * Both save on change. The role uses the plan's own endpoints, so Admin → Monthly plan stays in
 * step; the switch is the account's `in_expenses`, which a new role also sets, so it sits
 * under the role, flips there, and waits while a role is being saved. Balances and net worth
 * count every account whatever it says.
 */
export function AccountPlanSection({ account }: { account: Account }) {
  const { t } = useTranslation();
  const settings = usePlanSettings();
  const { update } = useAccountMutations();
  // The list's copy, not the one the dialog opened with: a role change can flip the switch.
  const live = useAccounts().data?.find((a) => a.id === account.id) ?? account;
  const plan = settings.data?.accounts.find((a) => a.account_id === account.id);
  const roleBusy = useRoleBusy(account.id);
  const trackerName = useTrackerName(live.tracker_id);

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
    role = <AccountRoleSelect plan={plan} />;
  }

  return (
    <>
      {role}
      {/* A Kraken account has no entries: Expenses never concerns it. */}
      {account.kind !== "exchange" && live.tracker_id && (
        // A tracker's account is the tracker's to place: its entries show on its page, and the
        // server refuses the switch.
        <div className="flex flex-col gap-1.5">
          <Switch
            checked={false}
            label={t("accounts.inExpenses.label")}
            description={t("accounts.inExpenses.tracker", {
              name: trackerName ?? t("accounts.inExpenses.trackerFallback"),
            })}
            disabled
            onChange={() => {}}
          />
          <AppLink
            to="/admin/trackers"
            search={{ tracker: live.tracker_id }}
            className="link text-sm"
          >
            {t("accounts.inExpenses.trackerLink")}
          </AppLink>
        </div>
      )}
      {account.kind !== "exchange" && !live.tracker_id && (
        <Switch
          checked={live.in_expenses}
          label={t("accounts.inExpenses.label")}
          description={t("accounts.inExpenses.hint")}
          disabled={update.isPending}
          // A role being saved sets it too: a press now would be overwritten, and Undo would
          // snapshot a value about to change.
          held={roleBusy}
          onChange={(next) =>
            update.mutate({ id: account.id, patch: { in_expenses: next } })
          }
        />
      )}
    </>
  );
}
