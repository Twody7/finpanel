import { useTranslation } from "react-i18next";
import type { Category } from "@/features/categories/useCategories";
import { Button } from "@/shared/ui/Button";
import { Select } from "@/shared/ui/Select";
import type { Outcome } from "../api";

type Props = {
  count: number;
  categories: Category[];
  onAssign: (o: Outcome) => void;
  onClear: () => void;
};

/** Replaces the filter row while rows are selected, on one line of the same height. */
export function BulkBar({ count, categories, onAssign, onClear }: Props) {
  const { t } = useTranslation();
  return (
    <div
      className="flex flex-wrap items-center gap-3"
      role="toolbar"
      aria-label={t("expenses.bulk.selected", { count })}
    >
      <span className="text-sm font-medium">
        {t("expenses.bulk.selected", { count })}
      </span>
      <div className="w-48">
        <Select
          label={t("expenses.bulk.assign")}
          hideLabel
          value=""
          onChange={(e) =>
            e.target.value &&
            onAssign({ kind: "category", category_id: e.target.value })
          }
          options={[
            { value: "", label: t("expenses.bulk.assignPlaceholder") },
            ...categories
              .filter((c) => !c.archived_at)
              .map((c) => ({ value: c.id, label: `${c.emoji} ${c.name}` })),
          ]}
          className="w-full"
        />
      </div>
      <Button
        variant="secondary"
        onClick={() => onAssign({ kind: "transfer" })}
      >
        {t("expenses.picker.transfer")}
      </Button>
      <Button
        variant="secondary"
        onClick={() => onAssign({ kind: "excluded" })}
      >
        {t("expenses.picker.exclude")}
      </Button>
      <Button variant="ghost" onClick={onClear}>
        {t("expenses.bulk.clear")}
      </Button>
    </div>
  );
}
