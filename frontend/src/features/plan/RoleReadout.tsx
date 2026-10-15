import { useTranslation } from "react-i18next";
import { AppLink } from "@/app/AppLink";
import type { RoledAccount } from "./roleDraft";

/**
 * An account's role in Admin → Monthly plan: shown, not edited. Text and a link to the
 * Accounts tab, where the role is chosen, rather than a disabled select, which would read as
 * "can't do this" instead of "done elsewhere". A term and its definition, laid out like a
 * field: the label above, the value at the height of the inputs beside it, the hint below.
 */
export function RoleReadout({ account }: { account: RoledAccount }) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col gap-1.5">
      <dl className="flex flex-col gap-1.5">
        <dt className="text-sm font-medium text-text">
          {t("admin.plan.accounts.role")}
        </dt>
        <dd className="flex min-h-10 flex-wrap items-center gap-x-3 gap-y-1 text-sm">
          <span className="font-medium text-text">
            {t(`admin.plan.accounts.roles.${account.role}`)}
          </span>
          <AppLink
            to="/admin/accounts"
            search={{ account: account.account_id }}
            className="link text-sm"
            aria-label={t("admin.plan.accounts.roleChangeNamed", {
              name: account.display_name,
            })}
          >
            {t("admin.plan.accounts.roleChange")}
          </AppLink>
        </dd>
      </dl>
      <p className="text-xs text-text-muted">
        {t(`admin.plan.accounts.roleHint.${account.role}`)}
      </p>
    </div>
  );
}
