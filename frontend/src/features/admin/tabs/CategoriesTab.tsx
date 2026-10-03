import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/shared/ui/Button";
import { Card, SectionHeader } from "@/shared/ui/Card";
import { TableSkeleton } from "@/shared/ui/TableSkeleton";
import { errorMessage } from "@/shared/api/errorMessage";
import { CategoryEditor } from "@/features/categories/CategoryEditor";
import {
  useCategories,
  useCategoryMutations,
} from "@/features/categories/useCategories";

export function CategoriesTab() {
  const { t } = useTranslation();
  // Archived ones included: the editor lists them in its own section with a Restore button.
  const categories = useCategories(true);
  const { create, update, archive, restore, reorder, seed } =
    useCategoryMutations();
  const [error, setError] = useState<string | null>(null);

  const onSuccess = () => setError(null);
  const onError = (err: unknown) => setError(errorMessage(err, t));

  // Without this the first paint is the empty state, identical to a household that
  // genuinely has no categories. Shaped like the list card it stands in for.
  if (categories.isPending)
    return (
      <div className="grid w-full items-start gap-6 2xl:grid-cols-[minmax(0,1fr)_20rem]">
        <Card className="flex flex-col gap-3">
          <SectionHeader title={t("categories.title")} />
          <TableSkeleton />
        </Card>
      </div>
    );

  return (
    <div className="flex flex-col gap-4">
      <CategoryEditor
        framed
        categories={categories.data ?? []}
        onCreate={(c) => create.mutate(c, { onSuccess, onError })}
        onUpdate={(id, patch) =>
          update.mutate({ id, patch }, { onSuccess, onError })
        }
        onArchive={(id) => archive.mutate(id, { onSuccess, onError })}
        onRestore={(id) => restore.mutate(id, { onSuccess, onError })}
        onReorder={(ids) => reorder.mutate(ids, { onSuccess, onError })}
        // Rendered in the list card's empty state, not bare on the page background.
        emptyAction={
          categories.data && categories.data.length === 0 ? (
            // The empty state's one next step, so it is the primary action here.
            <Button
              loading={seed.isPending}
              onClick={() => seed.mutate(undefined, { onSuccess, onError })}
            >
              {t("admin.categories.seedDefaults")}
            </Button>
          ) : undefined
        }
        error={error}
      />
    </div>
  );
}
