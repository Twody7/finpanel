import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { AppLink } from "@/app/AppLink";
import {
  planKeys,
  usePlanSettings,
  useSaveRole,
  type PlanAccount,
  type PlanAccountIn,
} from "@/features/plan/api";
import {
  ROLES,
  isDestination,
  type RoleChoice,
} from "@/features/plan/roleDraft";
import { api, unwrap } from "@/shared/api/client";
import { errorMessage } from "@/shared/api/errorMessage";
import { Alert } from "@/shared/ui/Alert";
import { Select } from "@/shared/ui/Select";
import { useToast } from "@/shared/ui/Toast";
import { useAccounts } from "./useAccounts";

/** What the account was before a role change: everything Undo puts back. */
type Before = { plan: PlanAccount; inExpenses: boolean | undefined };

/** The body that restores a stored role with every value it held, or null for "Not in the
 *  routine" (a DELETE). Match text only exists for an account tracked by hand. */
function restoreBody(p: PlanAccount): PlanAccountIn | null {
  if (p.role === null) return null;
  if (p.role === "everyday")
    return { role: "everyday", buffer: p.buffer ?? "0" };
  return {
    role: p.role,
    share: p.share ?? "0",
    ...(p.kind === "manual" ? { match_text: p.match_text } : {}),
  };
}

// Each change gets its own toast: an earlier one's Undo restores what came before it.
let changes = 0;

/**
 * One account's monthly-plan role on the Accounts tab: a select that saves on change, like
 * the dialog's other settings. It sends the role alone, so the server keeps the buffer, share
 * and match text the new role can hold; those are set in Admin → Monthly plan, which the link
 * below points to. Undo (in the toast) puts back the role with every stored value, then Show
 * in Expenses, which a role change also sets.
 *
 * `layout="row"` is the new-accounts panel's cell: there the panel's description already says
 * what a role does to Show in Expenses, so the hint doesn't repeat it.
 */
export function AccountRoleSelect({
  plan,
  layout = "stack",
}: {
  plan: PlanAccount;
  layout?: "stack" | "row";
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const qc = useQueryClient();
  const base = usePlanSettings().data?.currency;
  const live = useAccounts().data?.find((a) => a.id === plan.account_id);
  const { save, pending } = useSaveRole();
  const [error, setError] = useState<string | null>(null);

  const saved: RoleChoice = plan.role ?? "none";
  // The role being saved, shown (and the select held) until the plan has been read back, or
  // the save fails. It only holds while the stored role is still the one it was chosen from.
  const [choice, setChoice] = useState<{
    from: RoleChoice;
    to: RoleChoice;
  } | null>(null);
  if (choice && choice.from !== saved) setChoice(null);
  const value = choice?.from === saved ? choice.to : saved;

  // The undo writes outlive this component (the toast stays after the dialog closes), so they
  // go straight to the API and refresh through the query client, never through a mutation.
  const id = plan.account_id;
  const name = plan.display_name;
  // Resolves once the plan and the accounts have been read again.
  const refresh = () =>
    Promise.all([
      qc.invalidateQueries({ queryKey: ["plan"] }),
      qc.invalidateQueries({ queryKey: ["accounts"] }),
      qc.invalidateQueries({ queryKey: ["expenses"] }),
    ]);
  // Held until the restored role has been read back, so a change made right after an Undo
  // snapshots what Undo put back, not what it replaced.
  const [undoing, setUndoing] = useState(false);
  const undoRunning = useRef(false);
  const undo = async (before: Before) => {
    if (undoRunning.current) return;
    undoRunning.current = true;
    setUndoing(true);
    setChoice(null);
    setError(null);
    try {
      const body = restoreBody(before.plan);
      const path = { params: { path: { account_id: id } } };
      if (body === null)
        await api.DELETE("/plan/settings/accounts/{account_id}", path);
      else
        await api.PUT("/plan/settings/accounts/{account_id}", {
          ...path,
          body,
        });
      if (before.inExpenses !== undefined) {
        // Whatever the two role writes did to it, it ends as it was.
        const now = unwrap(await api.GET("/accounts")).find((a) => a.id === id);
        if (now && now.in_expenses !== before.inExpenses) {
          await api.PATCH("/accounts/{account_id}", {
            params: { path: { account_id: id } },
            body: { in_expenses: before.inExpenses },
          });
        }
      }
    } catch (e) {
      toast.push({ kind: "error", message: errorMessage(e, t) });
    } finally {
      await refresh().catch(() => {});
      undoRunning.current = false;
      setUndoing(false);
    }
  };

  const change = async (next: RoleChoice) => {
    const before: Before = { plan, inExpenses: live?.in_expenses };
    setError(null);
    setChoice({ from: saved, to: next });
    try {
      await save(id, next === "none" ? null : { role: next });
    } catch (e) {
      setChoice(null);
      setError(t("accounts.role.saveFailed", { reason: errorMessage(e, t) }));
      return;
    }
    toast.push({
      kind: "success",
      message:
        next === "none"
          ? t("accounts.role.removed", { name })
          : t("accounts.role.saved", {
              name,
              role: t(`admin.plan.accounts.roles.${next}`),
            }),
      dedupeKey: `role-${id}-${++changes}`,
      action: { label: t("common.undo"), onClick: () => void undo(before) },
    });
    // The save already asked for the plan again: wait for that read (not a second one), so
    // the next change snapshots what is stored now.
    await qc
      .invalidateQueries(
        { queryKey: planKeys.settings },
        { cancelRefetch: false },
      )
      .catch(() => {});
    setChoice(null);
  };

  let hint: string;
  if (!plan.eligible) {
    hint = t("admin.plan.accounts.otherCurrency", {
      currency: plan.currency,
      base,
    });
  } else {
    hint = t(`admin.plan.accounts.roleHint.${value}`);
    if (layout === "stack") hint = `${hint} ${t("accounts.role.expensesNote")}`;
  }

  let planLink: string | null = null;
  if (plan.eligible && saved === "everyday")
    planLink = t("accounts.role.planLink.everyday");
  else if (plan.eligible && isDestination(saved))
    planLink = t("accounts.role.planLink.destination");

  return (
    <div className="flex min-w-0 flex-col gap-2">
      <Select
        className="w-full"
        label={t("admin.plan.accounts.role")}
        hint={hint}
        value={plan.eligible ? value : "none"}
        // Also while a saved change waits for the refetched plan (`choice`) and while Undo
        // runs: a second change must snapshot the stored values, never stale ones.
        disabled={!plan.eligible || pending || choice !== null || undoing}
        options={ROLES.map((r) => ({
          value: r,
          label: t(`admin.plan.accounts.roles.${r}`),
        }))}
        onChange={(e) => void change(e.target.value as RoleChoice)}
      />
      {planLink && (
        <AppLink to="/admin/plan" className="link w-fit text-sm">
          {planLink}
        </AppLink>
      )}
      {error && (
        <Alert tone="danger" role="alert">
          {error}
        </Alert>
      )}
    </div>
  );
}
