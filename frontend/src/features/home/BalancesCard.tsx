import { useId } from "react";
import { useTranslation } from "react-i18next";
import { Landmark } from "lucide-react";
import { AppLink } from "@/app/AppLink";
import { useNavigateFn } from "@/app/navigate";
import { useLocale } from "@/features/household/useLocale";
import { formatMoney, formatRelative } from "@/shared/format";
import { balanceDisplayedAt } from "@/features/accounts/status";
import { useAccounts } from "@/features/accounts/useAccounts";
import { Badge } from "@/shared/ui/Badge";
import { Button } from "@/shared/ui/Button";
import { CARD, SectionHeader } from "@/shared/ui/Card";
import { EmptyState } from "@/shared/ui/EmptyState";
import { ACCOUNTS_ROUTE } from "./balances";

/**
 * Every account behind Home's cash figure, each with its own currency and how fresh its
 * balance is. Read-only: fixing anything happens in Admin → Accounts, one click away.
 */
export function BalancesCard() {
  const { t, i18n } = useTranslation();
  const locale = useLocale();
  const navigate = useNavigateFn();
  const headingId = useId();
  const accountsQuery = useAccounts();

  // Not resolved yet on first paint; render nothing rather than flash an empty state that a
  // moment later turns into a full list.
  if (accountsQuery.isPending) return null;
  const accounts = accountsQuery.data ?? [];
  // The ISO code only earns its place once currencies mix; with one, the symbol says it.
  const mixed = new Set(accounts.map((a) => a.currency)).size > 1;

  if (accounts.length === 0) {
    return (
      <EmptyState
        icon={<Landmark />}
        title={t("home.balances.empty.title")}
        body={t("home.balances.empty.body")}
        action={
          <Button onClick={() => navigate({ to: ACCOUNTS_ROUTE })}>
            {t("home.balances.empty.action")}
          </Button>
        }
      />
    );
  }

  return (
    <section aria-labelledby={headingId} className={CARD}>
      <SectionHeader
        titleId={headingId}
        title={t("home.balances.title")}
        className="px-4 pt-4 sm:px-5"
        actions={
          <AppLink to={ACCOUNTS_ROUTE} className="link-action">
            {t("home.balances.manage")}
          </AppLink>
        }
      />
      <ul
        className="mt-2 divide-y divide-border border-t border-border"
        data-testid="account-rows"
      >
        {accounts.map((a) => (
          <li
            key={a.id}
            className="flex items-start justify-between gap-4 px-4 py-3 sm:px-5"
          >
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="truncate text-sm font-medium">
                {a.display_name}
              </span>
              <span className="truncate text-xs text-text-muted">
                {a.aspsp_name}
                {a.iban_tail && <span> ••••{a.iban_tail}</span>}
              </span>
              {/* Hiding this row would make the total look broken instead of correct. */}
              {!a.include_in_totals && (
                <span className="mt-1">
                  <Badge>{t("home.balances.notInTotals")}</Badge>
                </span>
              )}
            </div>
            <div className="flex shrink-0 flex-col items-end gap-0.5 text-right">
              {a.balance ? (
                <>
                  {/* With mixed currencies each row says its own rather than leave a bare
                      symbol to guess at. */}
                  <span className="flex items-baseline gap-1.5">
                    {mixed && (
                      <span className="text-xs text-text-muted">
                        {a.balance.currency}
                      </span>
                    )}
                    <span className="text-sm font-medium tabular-nums">
                      {formatMoney(
                        a.balance.amount,
                        a.balance.currency,
                        locale,
                      )}
                    </span>
                  </span>
                  <span className="text-xs text-text-muted">
                    {formatRelative(
                      balanceDisplayedAt(a, a.balance),
                      i18n.language,
                    )}
                  </span>
                </>
              ) : (
                <span className="text-xs text-text-muted">
                  {t("accounts.sync.waiting")}
                </span>
              )}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
