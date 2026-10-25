import { useId, useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import { TrendingUp } from "lucide-react";
import { AppLink } from "@/app/AppLink";
import { useAccounts } from "@/features/accounts/useAccounts";
import { useLocale } from "@/features/household/useLocale";
import type { Overview } from "@/features/investments/api";
import { sign } from "@/shared/decimal";
import { formatMoney } from "@/shared/format";
import { useHideAmounts } from "@/shared/privacy";
import { Button } from "@/shared/ui/Button";
import { CARD, CARD_PADDING, SectionHeader } from "@/shared/ui/Card";
import { Sensitive } from "@/shared/ui/Sensitive";
import { Skeleton } from "@/shared/ui/Skeleton";

type Owned = Overview["owned_accounts"][number];

/** How many accounts the compact card lists before "+N more". */
const FOLDED = 2;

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
 * "Accounts in their name" (UX review §3.4): each account given to the child, with its cash
 * and what it holds in investments; read-only, as accounts are managed on Admin → Accounts.
 * Without any, how to give them one. `compact` is the card beside the split (UX review
 * children-row §2.1): two accounts, then "+N more" expanding in place, the kind in the
 * name's tooltip and the investments as a small chip.
 */
export function OwnedAccounts({
  overview,
  compact = false,
}: {
  overview: Overview;
  compact?: boolean;
}) {
  const { t } = useTranslation();
  const titleId = useId();
  const owned = [...overview.owned_accounts].sort((a, b) =>
    a.display_name.localeCompare(b.display_name),
  );
  return (
    <section
      aria-labelledby={titleId}
      className={`${CARD} ${CARD_PADDING} flex flex-col gap-2 ${
        compact ? "[container-type:inline-size]" : ""
      }`}
    >
      <SectionHeader titleId={titleId} title={t("children.accounts.title")} />
      {owned.length === 0 ? (
        <NoneYet />
      ) : compact ? (
        <CompactList owned={owned} currency={overview.currency} />
      ) : (
        <FullList owned={owned} currency={overview.currency} />
      )}
    </section>
  );
}

function FullList({ owned, currency }: { owned: Owned[]; currency: string }) {
  const locale = useLocale();
  const what = useAccountKind();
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
        </li>
      ))}
    </ul>
  );
}

function CompactList({
  owned,
  currency,
}: {
  owned: Owned[];
  currency: string;
}) {
  const { t } = useTranslation();
  const locale = useLocale();
  const what = useAccountKind();
  const [hidden] = useHideAmounts();
  const listId = useId();
  const [open, setOpen] = useState(false);
  const shown = open ? owned : owned.slice(0, FOLDED);
  const folded = owned.length - FOLDED;
  return (
    <>
      <ul id={listId} className="flex flex-col divide-y divide-border">
        {shown.map((a) => {
          const invested = formatMoney(a.holdings_value, currency, locale);
          return (
            <li
              key={a.account_id}
              className="flex items-center justify-between gap-3 py-2.5"
            >
              <span
                title={[a.display_name, what(a.account_id)]
                  .filter(Boolean)
                  .join(" · ")}
                className="min-w-0 truncate text-sm font-medium text-text"
              >
                {a.display_name}
              </span>
              {/* Under 26rem of card the chip drops under the balance. */}
              <div className="flex shrink-0 flex-col items-end gap-0.5 [@container(min-width:26rem)]:flex-row [@container(min-width:26rem)]:items-center [@container(min-width:26rem)]:gap-2">
                <Balance account={a} />
                {sign(a.holdings_value) > 0 && (
                  <span
                    title={t("children.accounts.investedTip")}
                    className="inline-flex items-center gap-1 whitespace-nowrap text-xs text-text-muted"
                  >
                    <TrendingUp aria-hidden="true" className="h-3.5 w-3.5" />
                    <span aria-hidden="true">
                      <Sensitive>{invested}</Sensitive>
                    </span>
                    <span className="sr-only">
                      {t("children.accounts.investedSr", {
                        amount: hidden ? t("common.amountHidden") : invested,
                      })}
                    </span>
                  </span>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      {folded > 0 && (
        // After the list, so it moves down as the rows open above it: the next click lands
        // on the same control, now Show less.
        <div className="pt-1">
          <Button
            variant="secondary"
            size="sm"
            aria-expanded={open}
            aria-controls={listId}
            onClick={() => setOpen((o) => !o)}
          >
            {open
              ? t("children.accounts.less")
              : t("children.accounts.more", { count: folded })}
          </Button>
        </div>
      )}
    </>
  );
}

/** The compact card's outline while the overview loads: its header and two rows. */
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
