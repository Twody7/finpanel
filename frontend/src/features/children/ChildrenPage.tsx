import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate, useParams } from "@tanstack/react-router";
import { PiggyBank } from "lucide-react";
import { AppLink } from "@/app/AppLink";
import { useDocumentTitle } from "@/app/useDocumentTitle";
import { ShowMeAround } from "@/app/tours/ShowMeAround";
import { useOverview } from "@/features/investments/api";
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
  ROW,
  ROW_CONTAINER,
  Sections,
  UpdatedLine,
} from "@/features/investments/InvestmentsPage";
import { InvestmentsKpisSkeleton } from "@/features/investments/InvestmentsKpis";
import { OwnerContext, type Owner } from "@/features/investments/owner";
import {
  RecentActivity,
  RecentActivitySkeleton,
} from "@/features/investments/RecentActivity";
import { SplitDonutsSkeleton } from "@/features/investments/SplitDonuts";
import { useSettingsSchema } from "@/features/settings/useSettings";
import { errorMessage } from "@/shared/api/errorMessage";
import { Alert } from "@/shared/ui/Alert";
import { buttonClass, Button } from "@/shared/ui/Button";
import { EmptyState } from "@/shared/ui/EmptyState";
import { PAGE, PageHeader } from "@/shared/ui/PageHeader";
import { Skeleton } from "@/shared/ui/Skeleton";
import { Tabs, tabId, tabPanelId } from "@/shared/ui/Tabs";
import { useChildren, useChildrenPageOn, type Child } from "./api";
import { ChildMark } from "./ChildMark";
import { OwnedAccounts, OwnedAccountsSkeleton } from "./OwnedAccounts";
import "./tour";

/**
 * Children's savings (UX review §3): the Investments page pointed at one child, with what
 * is in their name besides (Ruling 67: the split beside recent activity, stretched to one
 * height; then the holdings; then their accounts, the full list, full width). One tab per child, the child's id in the URL; with one child, no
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
  const plainHeader = (
    <PageHeader title={t("children.title")} actions={<ShowMeAround />} />
  );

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
        actionProps={{ "data-tour": "children.child" }}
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
      actions={<ShowMeAround />}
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
  if (single)
    return page(<div data-tour="children.child">{header}</div>, content);
  return page(
    header,
    // The strip and its panel are one block, as on Expenses.
    <div className="flex flex-col gap-4">
      <div data-tour="children.child">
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
      </div>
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
    <div aria-busy="true" className="grid grid-cols-1 gap-6">
      <InvestmentsKpisSkeleton />
      <div className={ROW_CONTAINER}>
        <div className={ROW}>
          <SplitDonutsSkeleton />
          <RecentActivitySkeleton />
        </div>
      </div>
      <HoldingsCardSkeleton />
      <OwnedAccountsSkeleton />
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
            <TradeButton onClick={actions.trade} tour="children.trade" />
            <AppLink
              to="/admin/accounts"
              className={buttonClass("secondary")}
              data-tour="children.accounts"
            >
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
          action={<TradeButton onClick={actions.trade} tour="children.trade" />}
        />
        <OwnedAccounts overview={data} />
      </div>
    );
  else
    body = (
      <Sections
        overview={data}
        actions={actions}
        beside={<RecentActivity overview={data} />}
        below={<OwnedAccounts overview={data} />}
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
