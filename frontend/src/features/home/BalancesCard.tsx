import { useId } from "react";
import { useTranslation } from "react-i18next";
import { Landmark } from "lucide-react";
import { AppLink } from "@/app/AppLink";
import { useLocale } from "@/features/household/useLocale";
import { sign } from "@/shared/decimal";
import { formatMoney, formatRelative } from "@/shared/format";
import { balanceDisplayedAt } from "@/features/accounts/status";
import { useAccounts } from "@/features/accounts/useAccounts";
import { Badge } from "@/shared/ui/Badge";
import { buttonClass } from "@/shared/ui/Button";
import { CARD, SectionHeader } from "@/shared/ui/Card";
import { EmptyState } from "@/shared/ui/EmptyState";
import { Sensitive } from "@/shared/ui/Sensitive";
import { ACCOUNTS_ROUTE } from "./balances";

const SHOWN = 5;

/**
 * The accounts behind the Dashboard's cash figure, each with its own currency and how fresh
 * its balance is; the first five here, all of them in Admin → Accounts. Read-only: fixing
 * anything happens there, one click away.
 */
export function BalancesCard() {
  const { t, i18n } = useTranslation();
  const locale = useLocale();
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
      // A grid's single row stretches, so the empty card matches its neighbour's height.
      <div className="grid h-full">
        <EmptyState
          icon={<Landmark />}
          title={t("home.balances.empty.title")}
          body={t("home.balances.empty.body")}
          action={
            // A move to the Accounts tab: a real link, in the primary button's look.
            <AppLink to={ACCOUNTS_ROUTE} className={buttonClass("primary")}>
              {t("home.balances.empty.action")}
            </AppLink>
          }
        />
      </div>
    );
  }

  return (
    <section
      aria-labelledby={headingId}
      className={`${CARD} flex h-full flex-col`}
    >
      <SectionHeader
        titleId={headingId}
        title={t("home.balances.title")}
        className="px-4 pt-4 sm:px-5"
        actions={
          <AppLink to={ACCOUNTS_ROUTE} className="link text-sm">
            {t("home.balances.manage")}
          </AppLink>
        }
      />
      <ul
        className="mt-2 divide-y divide-border border-t border-border"
        data-testid="account-rows"
      >
        {accounts.slice(0, SHOWN).map((a) => (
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
                    {/* An overdrawn balance keeps its minus sign; red is the second cue. */}
                    <span
                      className={`text-sm font-medium tabular-nums ${sign(a.balance.amount) < 0 ? "text-danger" : ""}`}
                    >
                      <Sensitive>
                        {formatMoney(
                          a.balance.amount,
                          a.balance.currency,
                          locale,
                        )}
                      </Sensitive>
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
      {accounts.length > SHOWN && (
        <div className="mt-auto border-t border-border px-4 py-3 sm:px-5">
          <AppLink to={ACCOUNTS_ROUTE} className="link text-sm">
            {t("home.balances.viewAll", { count: accounts.length })}
          </AppLink>
        </div>
      )}
    </section>
  );
}
