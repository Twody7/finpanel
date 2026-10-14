import { useEffect, useId, useRef, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { usePlanSettings } from "@/features/plan/api";
import { RoleEditor } from "@/features/plan/RoleEditor";
import { othersShareTotal } from "@/features/plan/roleDraft";
import { errorMessage } from "@/shared/api/errorMessage";
import { Alert } from "@/shared/ui/Alert";
import { Button } from "@/shared/ui/Button";
import { Card, SectionHeader } from "@/shared/ui/Card";
import { Skeleton } from "@/shared/ui/Skeleton";
import { useAccounts, type Account } from "./useAccounts";

// One row's grid: name, Role, its fields (capped, so the controls cluster beside Save role on
// wide screens), Save role. Stacked below 48rem of the panel's own width.
const ROW =
  "grid grid-cols-1 items-start gap-x-4 gap-y-3 py-4 first:pt-0 last:pb-0 [@container(min-width:48rem)]:grid-cols-[minmax(0,1fr)_12rem_minmax(0,22rem)_auto]";
const SAVE_CELL = "flex justify-end [@container(min-width:48rem)]:pt-6";

type PlanSettingsQuery = ReturnType<typeof usePlanSettings>;

/**
 * Right after accounts are added (by hand, or by a bank connection): each one's monthly-plan
 * role, without leaving the tab. Every account starts at "Not in the routine": nothing is
 * guessed. Never blocking: the list stays usable below, rows stay put once saved, and Done
 * (or leaving the tab) puts it away. Show in Expenses isn't here: the role sets it, and the
 * account's settings keep both for later.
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
  const nameId = useId();
  const plan = settings.data?.accounts.find((a) => a.account_id === account.id);

  let editor: ReactNode = null;
  if (plan && settings.data) {
    editor = (
      <RoleEditor
        layout="row"
        account={plan}
        base={settings.data.currency}
        othersTotal={othersShareTotal(settings.data.accounts, account.id)}
      />
    );
  } else if (settings.isPending || (settings.isFetching && !settings.isError)) {
    // Still loading, or refetching to list an account that was just added.
    editor = (
      <>
        <div aria-hidden="true" className="flex flex-col gap-1.5">
          <Skeleton className="h-4 w-12" />
          <Skeleton className="h-10 w-full" />
        </div>
        <div aria-hidden="true" />
        <div aria-hidden="true" className={SAVE_CELL}>
          <Skeleton className="h-8 w-24" />
        </div>
      </>
    );
  }
  // Otherwise the plan can't be read (the panel says so once) or doesn't list it: name only.

  return (
    <div role="group" aria-labelledby={nameId} className={ROW}>
      <div className="flex min-w-0 flex-col gap-0.5">
        <span id={nameId} className="truncate font-medium text-text">
          {account.display_name}
        </span>
        <span className="text-sm text-text-muted">
          {`${account.iban_tail ? `••••${account.iban_tail} · ` : ""}${account.currency}`}
        </span>
      </div>
      {editor}
    </div>
  );
}
