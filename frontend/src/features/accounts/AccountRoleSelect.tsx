import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { AppLink } from "@/app/AppLink";
import {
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
  // The role being saved, shown until the refetched plan carries it (or it fails). It only
  // holds while the stored role is still the one it was chosen from.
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
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["plan"] });
    void qc.invalidateQueries({ queryKey: ["accounts"] });
    void qc.invalidateQueries({ queryKey: ["expenses"] });
  };
  const undoing = useRef(false);
  const undo = async (before: Before) => {
    if (undoing.current) return;
    undoing.current = true;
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
      undoing.current = false;
      refresh();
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
        disabled={!plan.eligible || pending}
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
