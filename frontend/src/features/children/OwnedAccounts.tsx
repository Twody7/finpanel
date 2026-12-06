import { useId } from "react";
import { Trans, useTranslation } from "react-i18next";
import { AppLink } from "@/app/AppLink";
import { isWallet, useAccounts } from "@/features/accounts/useAccounts";
import { useLocale } from "@/features/household/useLocale";
import { holdsUnpriced, type Overview } from "@/features/investments/api";
import { sign } from "@/shared/decimal";
import { formatMoney } from "@/shared/format";
import { CARD, CARD_PADDING, SectionHeader } from "@/shared/ui/Card";
import { Sensitive, SensitiveFigure } from "@/shared/ui/Sensitive";
import { Skeleton } from "@/shared/ui/Skeleton";

type Owned = Overview["owned_accounts"][number];

/** What an account is, in the Accounts tab's words, once the accounts are read. */
function useAccountKind() {
  const { t } = useTranslation();
  const accounts = useAccounts().data;
  return (accountId: string) => {
    const a = accounts?.find((x) => x.id === accountId);
    if (!a) return null;
    if (a.kind === "manual" && a.manual_kind)
      return t(`accounts.manual.kind.${a.manual_kind}`, {
        defaultValue: a.manual_kind,
      });
    return a.aspsp_name;
  };
}

/** Whether an account in their name is a crypto wallet, once the accounts are read. */
function useIsWallet() {
  const accounts = useAccounts().data;
  return (accountId: string) => {
    const a = accounts?.find((x) => x.id === accountId);
    return !!a && isWallet(a);
  };
}

/** Without any account in their name: how to give them one, on one line. */
function NoneYet() {
  return (
    <p className="text-sm text-text-muted">
      <Trans
        i18nKey="children.accounts.none"
        components={{
          accounts: (
            <AppLink to="/admin/accounts" className="link">
              {null}
            </AppLink>
          ),
        }}
      />
    </p>
  );
}

/** The account's cash, red below zero; "No balance yet" without one. */
function Balance({ account }: { account: Owned }) {
  const { t } = useTranslation();
  const locale = useLocale();
  return account.cash ? (
    <span
      className={`whitespace-nowrap text-sm font-semibold tabular-nums ${
        sign(account.cash.amount) < 0 ? "text-danger" : "text-text"
      }`}
    >
      <Sensitive>
        {formatMoney(account.cash.amount, account.cash.currency, locale)}
      </Sensitive>
    </span>
  ) : (
    <span className="whitespace-nowrap text-sm text-text-muted">
      {t("children.accounts.noBalance")}
    </span>
  );
}

/**
 * "Accounts in their name" (UX review §3.4): every account given to the child, with its cash
 * and what it holds in investments; read-only, as accounts are managed on Admin → Accounts.
 * Without any, how to give them one.
 */
export function OwnedAccounts({ overview }: { overview: Overview }) {
  const { t } = useTranslation();
  const titleId = useId();
  const owned = [...overview.owned_accounts].sort((a, b) =>
    a.display_name.localeCompare(b.display_name),
  );
  return (
    <section
      aria-labelledby={titleId}
      className={`${CARD} ${CARD_PADDING} flex flex-col gap-2`}
      data-tour="children.accounts"
    >
      <SectionHeader titleId={titleId} title={t("children.accounts.title")} />
      {owned.length === 0 ? (
        <NoneYet />
      ) : (
        <FullList owned={owned} overview={overview} />
      )}
    </section>
  );
}

function FullList({ owned, overview }: { owned: Owned[]; overview: Overview }) {
  const { currency } = overview;
  const { t } = useTranslation();
  const locale = useLocale();
  const what = useAccountKind();
  const wallet = useIsWallet();
  return (
    <ul className="flex flex-col divide-y divide-border">
      {owned.map((a) => (
        <li
          key={a.account_id}
          className="flex items-start justify-between gap-4 py-3"
        >
          <div className="flex min-w-0 flex-col gap-0.5">
            <span
              title={a.display_name}
              className="truncate text-sm font-medium text-text"
            >
              {a.display_name}
            </span>
            {what(a.account_id) && (
              <span className="text-xs text-text-muted">
                {what(a.account_id)}
              </span>
            )}
          </div>
          {wallet(a.account_id) ? (
            // A wallet has no cash ("No balance yet" would be wrong): its coins' worth is its
            // figure, as on the Accounts tab.
            <div className="flex flex-col items-end text-right">
              {sign(a.holdings_value) > 0 ? (
                <span className="whitespace-nowrap text-sm text-text">
                  <Trans
                    i18nKey="accounts.investments"
                    values={{
                      amount: formatMoney(a.holdings_value, currency, locale),
                    }}
                    components={{ amount: <SensitiveFigure /> }}
                  />
                </span>
              ) : (
                <span className="whitespace-nowrap text-sm text-text-muted">
                  {t(
                    holdsUnpriced(overview, a.account_id)
                      ? "accounts.wallet.unpriced"
                      : "accounts.wallet.empty",
                  )}
                </span>
              )}
            </div>
          ) : (
            <div className="flex flex-col items-end gap-0.5 text-right">
              <Balance account={a} />
              {sign(a.holdings_value) > 0 && (
                <span className="whitespace-nowrap text-xs text-text-muted">
                  <Trans
                    i18nKey="accounts.investments"
                    values={{
                      amount: formatMoney(a.holdings_value, currency, locale),
                    }}
                    components={{ amount: <Sensitive>{null}</Sensitive> }}
                  />
                </span>
              )}
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}

/** The card's outline while the overview loads: its header and two rows. */
export function OwnedAccountsSkeleton() {
  return (
    <div
      aria-hidden="true"
      className={`${CARD} ${CARD_PADDING} flex flex-col gap-3`}
    >
      <Skeleton className="h-5 w-44" />
      <Skeleton className="h-10" />
      <Skeleton className="h-10" />
    </div>
  );
}
