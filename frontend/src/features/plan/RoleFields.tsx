import { useTranslation } from "react-i18next";
import { Input } from "@/shared/ui/Input";
import { Select } from "@/shared/ui/Select";
import { Adornment } from "./Adornment";
import type { PlanAccount } from "./api";
import {
  ROLES,
  isDestination,
  type Draft,
  type FieldErrors,
  type RoleChoice,
} from "./roleDraft";
import { ShareField } from "./ShareField";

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

/** What saving a new role does to the account's place in Expenses: everyday shows it, savings
 *  and investing hide it, and leaving the routine keeps whatever it was. Only a role change
 *  moves it, so nothing is said while the role is the saved one. */
function expensesOnSave(saved: RoleChoice, drafted: RoleChoice) {
  if (drafted === saved) return null;
  if (drafted === "everyday")
    return "admin.plan.accounts.expensesOnSave.everyday";
  if (isDestination(drafted))
    return "admin.plan.accounts.expensesOnSave.hidden";
  return "admin.plan.accounts.expensesOnSave.none";
}

/**
 * The role select and the fields its role takes: a buffer for everyday; a share and, for an
 * account tracked by hand, what transfers to it look like, for savings and investing. Shared
 * by Admin → Monthly plan and the Accounts tab. Renders two siblings (the select, then the
 * fields), so a grid can give them their own columns.
 */
export function RoleFields({
  account,
  draft,
  base,
  locale,
  fieldError,
  shareHint,
  onChange,
}: {
  account: PlanAccount;
  draft: Draft;
  /** The household's currency, for the other-currency note. */
  base: string;
  locale: string;
  fieldError: FieldErrors;
  /** Under the share: what all shares come to with this one (Accounts tab only). */
  shareHint?: string;
  onChange: (draft: Draft) => void;
}) {
  const { t } = useTranslation();
  let hint: string;
  if (account.eligible) {
    const consequence = expensesOnSave(account.role ?? "none", draft.role);
    hint = t(`admin.plan.accounts.roleHint.${draft.role}`);
    if (consequence) hint = `${hint} ${t(consequence)}`;
  } else {
    hint = t("admin.plan.accounts.otherCurrency", {
      currency: account.currency,
      base,
    });
  }
  return (
    <>
      <Select
        label={t("admin.plan.accounts.role")}
        hint={hint}
        value={account.eligible ? draft.role : "none"}
        disabled={!account.eligible}
        options={ROLES.map((r) => ({
          value: r,
          label: t(`admin.plan.accounts.roles.${r}`),
        }))}
        onChange={(e) =>
          onChange({ ...draft, role: e.target.value as RoleChoice })
        }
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
            onChange={(e) => onChange({ ...draft, buffer: e.target.value })}
            endAdornment={
              <Adornment>{currencySymbol(account.currency, locale)}</Adornment>
            }
          />
        )}
        {isDestination(draft.role) && account.eligible && (
          <ShareField
            value={draft.share}
            error={fieldError.share}
            hint={shareHint}
            onChange={(share) => onChange({ ...draft, share })}
          />
        )}
        {isDestination(draft.role) &&
          account.eligible &&
          account.kind === "manual" && (
            <Input
              label={t("admin.plan.accounts.matchText")}
              hint={t("admin.plan.accounts.matchHint")}
              value={draft.match}
              onChange={(e) => onChange({ ...draft, match: e.target.value })}
            />
          )}
      </div>
    </>
  );
}
