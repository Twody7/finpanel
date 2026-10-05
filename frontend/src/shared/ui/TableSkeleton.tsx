import { useTranslation } from "react-i18next";
import { Skeleton } from "./Skeleton";

type Props = { rows?: number };

/**
 * Placeholder rows for a list that isn't a `Table` (the category editor, the wizard's
 * encryption card). Same pulse as `Table`'s own skeleton so a pending fetch always looks
 * the same wherever it happens.
 */
export function TableSkeleton({ rows = 4 }: Props) {
  const { t } = useTranslation();
  return (
    <div role="status" aria-busy="true" className="flex flex-col gap-2">
      <span className="sr-only">{t("common.loading")}</span>
      {Array.from({ length: rows }, (_, i) => (
        <Skeleton key={i} className="h-9" />
      ))}
    </div>
  );
}
