import { useTranslation } from "react-i18next";
import { Plus, TrendingUp } from "lucide-react";
import { Button } from "@/shared/ui/Button";
import { EmptyState } from "@/shared/ui/EmptyState";

/**
 * A household with no holdings yet: what the page will show and the one way to start that
 * works for every broker, Record a buy. Only what works: no disabled buttons for ways to
 * start that a later version adds (imports, a synced exchange); they join this panel then,
 * under the primary action.
 */
export function StartPanel({ onRecordBuy }: { onRecordBuy: () => void }) {
  const { t } = useTranslation();
  return (
    <EmptyState
      icon={<TrendingUp />}
      titleAs="h2"
      title={t("investments.empty.title")}
      body={t("investments.empty.body")}
      action={
        <Button
          icon={<Plus aria-hidden="true" className="h-4 w-4" />}
          onClick={onRecordBuy}
        >
          {t("investments.holdings.recordBuy")}
        </Button>
      }
    />
  );
}
