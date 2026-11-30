import { useTranslation } from "react-i18next";
import { X } from "lucide-react";
import type { Category } from "@/features/categories/useCategories";
import { Button } from "@/shared/ui/Button";
import { Select } from "@/shared/ui/Select";
import { groupedOptions } from "@/features/trackers/grouping";
import type { Tracker } from "@/features/trackers/api";
import type { Outcome } from "../api";

type Props = {
  count: number;
  categories: Category[];
  /** Given, a tracker's categories come in groups named for it. */
  trackers?: Tracker[];
  onAssign: (o: Outcome) => void;
  onClear: () => void;
  /**
   * "inline" replaces the table's filter row on one line of the same height; "dock" is the
   * phone's bar under the list, stacked, with 44px targets.
   */
  layout?: "inline" | "dock";
};

export function BulkBar({
  count,
  categories,
  trackers,
  onAssign,
  onClear,
  layout = "inline",
}: Props) {
  const { t } = useTranslation();
  const dock = layout === "dock";
  const touch = dock ? "min-h-11" : "";
  const choices = groupedOptions(
    categories.filter((c) => !c.archived_at),
    trackers,
    (c) => ({ value: c.id, label: `${c.emoji} ${c.name}` }),
  );
  const assign = (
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
        ...choices.options,
      ]}
      groups={choices.groups}
      // Select's className sizes the wrapper; the control itself grows to 44px on a phone.
      className={dock ? "w-full [&_select]:min-h-11" : "w-full"}
    />
  );
  const transfer = (
    <Button
      variant="secondary"
      className={touch}
      onClick={() => onAssign({ kind: "transfer" })}
    >
      {t("expenses.picker.transfer")}
    </Button>
  );
  const exclude = (
    <Button
      variant="secondary"
      className={touch}
      onClick={() => onAssign({ kind: "excluded" })}
    >
      {t("expenses.picker.exclude")}
    </Button>
  );
  const clear = (
    <Button
      variant="secondary"
      className={touch}
      icon={<X aria-hidden="true" className="h-4 w-4" />}
      onClick={onClear}
    >
      {t("expenses.bulk.clear")}
    </Button>
  );
  const selectedLabel = (
    <span className="text-sm font-semibold tabular-nums text-text">
      {t("expenses.bulk.selected", { count })}
    </span>
  );

  return (
    <div
      className={
        dock ? "flex flex-col gap-2" : "flex flex-wrap items-center gap-3"
      }
      role="toolbar"
      aria-label={t("expenses.bulk.selected", { count })}
    >
      {dock ? (
        <>
          <div className="flex items-center justify-between gap-2">
            {selectedLabel}
            {clear}
          </div>
          {assign}
          <div className="grid grid-cols-2 gap-2">
            {transfer}
            {exclude}
          </div>
        </>
      ) : (
        <>
          {selectedLabel}
          <div className="w-48">{assign}</div>
          {transfer}
          {exclude}
          {clear}
        </>
      )}
    </div>
  );
}
