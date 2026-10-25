import { useEffect, useId, useMemo, useState, type ReactNode } from "react";
import { Trans, useTranslation } from "react-i18next";
import { useNavigate, useParams } from "@tanstack/react-router";
import { PiggyBank } from "lucide-react";
import { AppLink } from "@/app/AppLink";
import { useDocumentTitle } from "@/app/useDocumentTitle";
import { useAccounts } from "@/features/accounts/useAccounts";
import { useLocale } from "@/features/household/useLocale";
import { useOverview, type Overview } from "@/features/investments/api";
import {
  HoldingDialog,
  type HoldingActions,
  type HoldingRequest,
} from "@/features/investments/HoldingDialog";
import {
  HoldingsCardSkeleton,
  TradeButton,
} from "@/features/investments/HoldingsCard";
import {
  GRID,
  SIDE,
  Sections,
  UpdatedLine,
} from "@/features/investments/InvestmentsPage";
import { InvestmentsKpisSkeleton } from "@/features/investments/InvestmentsKpis";
import { OwnerContext, type Owner } from "@/features/investments/owner";
import { SplitDonutsSkeleton } from "@/features/investments/SplitDonuts";
import { useSettingsSchema } from "@/features/settings/useSettings";
import { errorMessage } from "@/shared/api/errorMessage";
import { sign } from "@/shared/decimal";
import { formatMoney } from "@/shared/format";
import { Alert } from "@/shared/ui/Alert";
import { buttonClass, Button } from "@/shared/ui/Button";
import { CARD, CARD_PADDING, SectionHeader } from "@/shared/ui/Card";
import { EmptyState } from "@/shared/ui/EmptyState";
import { PAGE, PageHeader } from "@/shared/ui/PageHeader";
import { Sensitive } from "@/shared/ui/Sensitive";
import { Skeleton } from "@/shared/ui/Skeleton";
import { Tabs, tabId, tabPanelId } from "@/shared/ui/Tabs";
import { useChildren, useChildrenPageOn, type Child } from "./api";
import { ChildMark } from "./ChildMark";

/**
 * Children's savings (UX review §3): the Investments page pointed at one child, with what
 * is in their name besides. One tab per child, the child's id in the URL; with one child, no
 * tabs and the name as the heading. Children never count in the household's figures, and the
 * household's never show here.
 */
export function ChildrenPage() {
  const { t } = useTranslation();
  const schema = useSettingsSchema();
  const on = useChildrenPageOn();
  const children = useChildren({ enabled: on });
  const navigate = useNavigate();
  const { tab } = useParams({ strict: false }) as { tab?: string };
  const list = useMemo(
    () => (children.data?.enabled ? children.data.children : []),
    [children.data],
  );
  // A removed child's address, or a bare /children, shows the first child.
  const selected = list.find((c) => c.id === tab) ?? list[0];
  const single = list.length === 1;
  useDocumentTitle(
    single && selected
      ? t("children.docTitle", { name: selected.name, count: list.length })
      : t("children.title"),
  );
  useEffect(() => {
    if (selected && tab !== selected.id)
      void navigate({
        to: "/children/{-$tab}",
        params: { tab: selected.id },
        replace: true,
      });
  }, [selected, tab, navigate]);
  // The selected child's figures: their header line reads them too.
  const overview = useOverview(selected?.id, { enabled: !!selected });
  const owner: Owner | undefined = useMemo(
    () => (selected ? { id: selected.id, name: selected.name } : undefined),
    [selected],
  );

  const page = (header: ReactNode, body: ReactNode) => (
    <section className={PAGE}>
      {header}
      {body}
    </section>
  );
  const plainHeader = <PageHeader title={t("children.title")} />;

  if (schema.isPending || (on && children.isPending))
    return page(
      <div aria-busy="true" className="flex flex-col gap-3">
        <Skeleton className="h-7 w-40" />
        <div className="flex gap-2">
          <Skeleton className="h-8 w-24" />
          <Skeleton className="h-8 w-24" />
        </div>
      </div>,
      <LoadingGrid />,
    );
  if (!on)
    return page(
      plainHeader,
      <EmptyState
        icon={<PiggyBank />}
        titleAs="h2"
        title={t("children.off.title")}
        body={t("children.off.body")}
        action={
          <AppLink
            to="/admin"
            hash="children"
            className={buttonClass("secondary")}
          >
            {t("children.off.action")}
          </AppLink>
        }
      />,
    );
  if (children.isError)
    return page(
      plainHeader,
      <Alert
        tone="danger"
        role="alert"
        action={
          <Button
            size="sm"
            variant="secondary"
            onClick={() => void children.refetch()}
          >
            {t("common.retry")}
          </Button>
        }
      >
        {errorMessage(children.error, t)}
      </Alert>,
    );
  if (!selected || !owner)
    return page(
      plainHeader,
      <EmptyState
        icon={<PiggyBank />}
        titleAs="h2"
        title={t("children.noChildren.title")}
        body={t("children.noChildren.body")}
        action={
          <AppLink to="/admin" hash="children" className={buttonClass()}>
            {t("children.noChildren.action")}
          </AppLink>
        }
      />,
    );

  const data = overview.data;
  const header = (
    <PageHeader
      title={single ? selected.name : t("children.title")}
      description={
        data ? (
          <UpdatedLine overview={data} />
        ) : overview.isPending ? (
          <Skeleton className="mt-1 h-4 w-32" />
        ) : undefined
      }
    />
  );
  const content = (
    <OwnerContext.Provider value={owner}>
      <ChildView key={selected.id} child={selected} overview={overview} />
    </OwnerContext.Provider>
  );
  if (single) return page(header, content);
  return page(
    header,
    // The strip and its panel are one block, as on Expenses.
    <div className="flex flex-col gap-4">
      <Tabs
        label={t("children.tabsLabel")}
        tabs={list.map((c) => ({
          key: c.id,
          label: c.name,
          icon: <ChildMark name={c.name} />,
          truncate: true,
        }))}
        value={selected.id}
        onChange={(id) =>
          void navigate({
            to: "/children/{-$tab}",
            params: { tab: id },
            replace: true,
          })
        }
      />
      <div
        role="tabpanel"
        id={tabPanelId(selected.id)}
        aria-labelledby={tabId(selected.id)}
      >
        {content}
      </div>
    </div>,
  );
}

function LoadingGrid() {
  return (
    <div aria-busy="true" className={GRID}>
      <InvestmentsKpisSkeleton />
      <div className={SIDE}>
        <SplitDonutsSkeleton />
      </div>
      <HoldingsCardSkeleton />
    </div>
  );
}

/** One child's figures, split, holdings and accounts, and the dialogs acting for them. */
function ChildView({
  child,
  overview,
}: {
  child: Child;
  overview: ReturnType<typeof useOverview>;
}) {
  const { t } = useTranslation();
  const [request, setRequest] = useState<HoldingRequest | null>(null);
  const actions: HoldingActions = useMemo(
    () => ({
      trade: () => setRequest({ mode: "trade" }),
      buy: (line) => setRequest({ mode: "more", line }),
      sell: (line) => setRequest({ mode: "sold", line }),
      menu: (line, action) => setRequest({ mode: action, line }),
      relist: (line) => setRequest({ mode: "relist", line }),
    }),
    [],
  );
  const data = overview.data;
  let body: ReactNode;
  if (!data && overview.isError)
    body = (
      <Alert tone="danger" role="alert">
        {errorMessage(overview.error, t)}
      </Alert>
    );
  else if (!data) body = <LoadingGrid />;
  else if (data.groups.length === 0 && data.owned_accounts.length === 0)
    body = (
      <EmptyState
        icon={<PiggyBank />}
        titleAs="h2"
        title={t("children.empty.title", { name: child.name })}
        body={t("children.empty.body", { name: child.name })}
        action={
          <div className="flex flex-wrap justify-center gap-2">
            <TradeButton onClick={actions.trade} />
            <AppLink to="/admin/accounts" className={buttonClass("secondary")}>
              {t("children.empty.openAccounts")}
            </AppLink>
          </div>
        }
      />
    );
  else if (data.groups.length === 0)
    body = (
      <div className="grid grid-cols-1 gap-6">
        <EmptyState
          icon={<PiggyBank />}
          titleAs="h2"
          title={t("children.empty.titleAccounts", { name: child.name })}
          body={t("children.empty.bodyAccounts", { name: child.name })}
          action={<TradeButton onClick={actions.trade} />}
        />
        <OwnedAccounts overview={data} />
      </div>
    );
  else
    body = (
      <Sections
        overview={data}
        actions={actions}
        extra={<OwnedAccounts overview={data} />}
      />
    );
  return (
    <>
      {body}
      {request && (
        <HoldingDialog request={request} onClose={() => setRequest(null)} />
      )}
    </>
  );
}

/**
 * "Accounts in their name" (UX review §3.4): each account given to the child, with its cash
 * and what it holds in investments; read-only, as accounts are managed on Admin → Accounts.
 * Without any, how to give them one.
 */
function OwnedAccounts({ overview }: { overview: Overview }) {
  const { t } = useTranslation();
  const locale = useLocale();
  const titleId = useId();
  const accounts = useAccounts().data;
  const owned = [...overview.owned_accounts].sort((a, b) =>
    a.display_name.localeCompare(b.display_name),
  );
  /** What the account is, in the Accounts tab's words. */
  const what = (accountId: string) => {
    const a = accounts?.find((x) => x.id === accountId);
    if (!a) return null;
    if (a.kind === "manual" && a.manual_kind)
      return t(`accounts.manual.kind.${a.manual_kind}`, {
        defaultValue: a.manual_kind,
      });
    return a.aspsp_name;
  };
  return (
    <section
      aria-labelledby={titleId}
      className={`${CARD} ${CARD_PADDING} flex flex-col gap-2`}
    >
      <SectionHeader titleId={titleId} title={t("children.accounts.title")} />
      {owned.length === 0 ? (
        <p className="py-1 text-sm text-text-muted">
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
      ) : (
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
                {a.cash ? (
                  <span
                    className={`whitespace-nowrap text-sm font-semibold tabular-nums ${
                      sign(a.cash.amount) < 0 ? "text-danger" : "text-text"
                    }`}
                  >
                    <Sensitive>
                      {formatMoney(a.cash.amount, a.cash.currency, locale)}
                    </Sensitive>
                  </span>
                ) : (
                  <span className="text-sm text-text-muted">
                    {t("children.accounts.noBalance")}
                  </span>
                )}
                {sign(a.holdings_value) > 0 && (
                  <span className="whitespace-nowrap text-xs text-text-muted">
                    <Trans
                      i18nKey="accounts.investments"
                      values={{
                        amount: formatMoney(
                          a.holdings_value,
                          overview.currency,
                          locale,
                        ),
                      }}
                      components={{ amount: <Sensitive>{null}</Sensitive> }}
                    />
                  </span>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
