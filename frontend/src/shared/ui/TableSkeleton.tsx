import { useTranslation } from "react-i18next";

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
        <span
          key={i}
          aria-hidden="true"
          className="h-8 animate-pulse rounded bg-text-muted/10"
        />
      ))}
    </div>
  );
}
