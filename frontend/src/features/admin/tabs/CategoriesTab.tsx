import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Switch } from "@/shared/ui/Switch";
import { Button } from "@/shared/ui/Button";
import { errorMessage } from "@/shared/api/errorMessage";
import { CategoryEditor } from "@/features/categories/CategoryEditor";
import {
  useCategories,
  useCategoryMutations,
} from "@/features/categories/useCategories";

export function CategoriesTab() {
  const { t } = useTranslation();
  const [includeArchived, setIncludeArchived] = useState(false);
  const categories = useCategories(includeArchived);
  const { create, update, archive, reorder, seed } = useCategoryMutations();
  const [error, setError] = useState<string | null>(null);

  const onSuccess = () => setError(null);
  const onError = (err: unknown) => setError(errorMessage(err, t));

  return (
    <div className="flex flex-col gap-4">
      <Switch
        label={t("admin.categories.includeArchived")}
        checked={includeArchived}
        onChange={setIncludeArchived}
      />
      <CategoryEditor
        categories={categories.data ?? []}
        onCreate={(c) => create.mutate(c, { onSuccess, onError })}
        onUpdate={(id, patch) =>
          update.mutate({ id, patch }, { onSuccess, onError })
        }
        onArchive={(id) => archive.mutate(id, { onSuccess, onError })}
        onReorder={(ids) => reorder.mutate(ids, { onSuccess, onError })}
      />
      {categories.data && categories.data.length === 0 && (
        <Button
          variant="secondary"
          onClick={() => seed.mutate(undefined, { onSuccess, onError })}
        >
          {t("admin.categories.seedDefaults")}
        </Button>
      )}
      {error && (
        <p role="alert" className="text-sm text-negative">
          {error}
        </p>
      )}
    </div>
  );
}
