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

  async function seedDefaults() {
    setError(null);
    try {
      await seed.mutateAsync();
    } catch (err) {
      setError(errorMessage(err, t));
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <Switch
        label={t("admin.categories.includeArchived")}
        checked={includeArchived}
        onChange={setIncludeArchived}
      />
      <CategoryEditor
        categories={categories.data ?? []}
        onCreate={(c) => create.mutate(c)}
        onUpdate={(id, patch) => update.mutate({ id, patch })}
        onArchive={(id) => archive.mutate(id)}
        onReorder={(ids) => reorder.mutate(ids)}
      />
      {categories.data && categories.data.length === 0 && (
        <Button variant="secondary" onClick={() => void seedDefaults()}>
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
