import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { AppLink } from "@/app/AppLink";
import {
  planKeys,
  usePlanSettings,
  useSaveRole,
  type PlanAccount,
  type PlanAccountIn,
  type PlanSettings,
} from "@/features/plan/api";
import {
  ROLES,
  isDestination,
  takesMatchText,
  type RoleChoice,
} from "@/features/plan/roleDraft";
import { api, unwrap } from "@/shared/api/client";
import { errorMessage } from "@/shared/api/errorMessage";
import { Alert } from "@/shared/ui/Alert";
import { Select } from "@/shared/ui/Select";
import { useToast } from "@/shared/ui/Toast";
import {
  chooseRole,
  dropChosenRole,
  queueRoleWrite,
  settleChosenRole,
  takeChosenRole,
  useRoleBusy,
} from "./roleWrites";
import { useAccounts, type Account } from "./useAccounts";

/** What the account was before a role change: everything Undo puts back. */
type Before = { plan: PlanAccount; inExpenses: boolean | undefined };

/** The body that restores a stored role with every value it held, or null for "Not in the
 *  routine" (a DELETE). Match text only exists for an account tracked by hand or at an
 *  exchange. */
function restoreBody(p: PlanAccount): PlanAccountIn | null {
  if (p.role === null) return null;
  if (p.role === "everyday")
    return { role: "everyday", buffer: p.buffer ?? "0" };
  return {
    role: p.role,
    share: p.share ?? "0",
    ...(takesMatchText(p.kind) ? { match_text: p.match_text } : {}),
  };
}

// Each saved change gets its own toast: an earlier one's Undo restores what came before it.
let changes = 0;

/** How long the select waits for another change before saving the role chosen. On Windows
 *  and Linux the arrow keys change a closed select one option at a time, firing a change at
 *  each step: only the role the person settles on is saved. Leaving the select saves at once. */
export const ROLE_SAVE_DELAY_MS = 700;

/**
 * One account's monthly-plan role on the Accounts tab: a select that saves the role the person
 * settles on, like the dialog's other settings save on change. It sends the role alone, so the
 * server keeps the buffer, share and match text the new role can hold; those are set in Admin
 * → Monthly plan, which the link below points to. Undo (in the toast) puts back the role with
 * every stored value, then Show in Expenses, which a role change also sets.
 *
 * The select is never disabled while it saves (a disabled control drops the keyboard focus):
 * it is `aria-busy`, and a role chosen meanwhile is saved after the running write, with its
 * own toast and Undo (`roleWrites`).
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
  // Watched here too, so a role write's read-back waits for Show in Expenses as well.
  const live = useAccounts().data?.find((a) => a.id === plan.account_id);
  const { save } = useSaveRole();
  const [error, setError] = useState<string | null>(null);
  const id = plan.account_id;
  const name = plan.display_name;
  const busy = useRoleBusy(id);

  const saved: RoleChoice = plan.role ?? "none";
  // The role chosen, shown until it has been saved and read back (or its save fails).
  const [shown, setShown] = useState<RoleChoice | null>(null);
  if (shown !== null && !busy && shown === saved) setShown(null);
  useEffect(() => {
    // Settled on something other than what was shown (a read that failed, a write elsewhere):
    // show what is stored, once the reads that settled it have rendered.
    if (busy || shown === null) return;
    const later = setTimeout(() => setShown(null), 0);
    return () => clearTimeout(later);
  }, [busy, shown]);
  const value = shown ?? saved;

  // What is stored now: the cached plan and accounts, which every write reads back before the
  // next one runs. The props can lag a render behind.
  const latest = useRef({ plan, inExpenses: live?.in_expenses });
  latest.current = { plan, inExpenses: live?.in_expenses };
  // A save often finishes after its dialog has closed: its failure then goes to a toast.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const stored = (): Before => ({
    plan:
      qc
        .getQueryData<PlanSettings>(planKeys.settings)
        ?.accounts.find((a) => a.account_id === id) ?? latest.current.plan,
    inExpenses:
      qc.getQueryData<Account[]>(["accounts"])?.find((a) => a.id === id)
        ?.in_expenses ?? latest.current.inExpenses,
  });
  // Resolves once the plan's settings and the accounts a role write refreshed have been read
  // again (the write already asked for them: wait for those reads, not second ones).
  const readBack = () =>
    Promise.all([
      qc.invalidateQueries(
        { queryKey: planKeys.settings, exact: true },
        { cancelRefetch: false },
      ),
      qc.invalidateQueries(
        { queryKey: ["accounts"], exact: true },
        { cancelRefetch: false },
      ),
    ]).catch(() => {});

  // The writes outlive this component (the toast stays after the dialog closes), so they only
  // use the query client, the API and the toasts, never this component's state.
  const undo = async (before: Before) => {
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
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["plan"] }),
        qc.invalidateQueries({ queryKey: ["accounts"] }),
        qc.invalidateQueries({ queryKey: ["expenses"] }),
      ]).catch(() => {});
    }
  };

  // Saves the latest role chosen, if a save before it hasn't already taken it.
  const saveChosen = async () => {
    const next = takeChosenRole(id);
    if (next === null) return;
    const before = stored();
    // Back on the stored role (say Savings → Investing → Savings): nothing to save.
    if ((before.plan.role ?? "none") === next) return;
    try {
      await save(id, next === "none" ? null : { role: next });
    } catch (e) {
      // The select goes back to the stored role; a role chosen meanwhile goes with it.
      dropChosenRole(id);
      const reason = errorMessage(e, t);
      if (mounted.current) {
        setShown(null);
        setError(t("accounts.role.saveFailed", { reason }));
      } else {
        toast.push({
          kind: "error",
          message: t("accounts.role.saveFailedClosed", { name, reason }),
        });
      }
      return;
    }
    let undone = false;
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
      action: {
        label: t("common.undo"),
        onClick: () => {
          if (undone) return;
          undone = true;
          void queueRoleWrite(id, () => undo(before));
        },
      },
    });
    // The next write snapshots what is stored now.
    await readBack();
  };

  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flush = () => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
    if (settleChosenRole(id)) void queueRoleWrite(id, saveChosen);
  };
  const flushLatest = useRef(flush);
  flushLatest.current = flush;
  // Closed (its dialog shut) with a role chosen and not yet saved: save it now.
  useEffect(
    () => () => {
      if (timer.current !== null) flushLatest.current();
    },
    [],
  );

  const change = (next: RoleChoice) => {
    setError(null);
    setShown(next);
    chooseRole(id, next);
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = setTimeout(() => flushLatest.current(), ROLE_SAVE_DELAY_MS);
  };

  let hint: string;
  if (!plan.eligible) {
    hint = t("admin.plan.accounts.otherCurrency", {
      currency: plan.currency,
      base,
    });
  } else {
    hint = t(`admin.plan.accounts.roleHint.${value}`);
    if (layout === "stack" && !live?.tracker_id)
      hint = `${hint} ${t("accounts.role.expensesNote")}`;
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
        disabled={!plan.eligible}
        aria-busy={busy}
        options={ROLES.map((r) => ({
          value: r,
          label: t(`admin.plan.accounts.roles.${r}`),
        }))}
        onChange={(e) => change(e.target.value as RoleChoice)}
        onBlur={flush}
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
