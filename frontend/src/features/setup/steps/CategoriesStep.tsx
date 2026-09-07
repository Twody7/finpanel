import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/shared/ui/Button";
import {
  useCategories,
  useCategoryMutations,
} from "@/features/categories/useCategories";
import { CategoryEditor } from "@/features/categories/CategoryEditor";

type Props = {
  onDone: () => void;
  onSkip: () => void;
  onFinishLater: () => void;
};

export function CategoriesStep({ onDone, onSkip, onFinishLater }: Props) {
  const { t } = useTranslation();
  const categories = useCategories();
  const { create, update, archive, reorder, seed } = useCategoryMutations();
  const seeded = useRef(false);

  useEffect(() => {
    if (!seeded.current && categories.data && categories.data.length === 0) {
      seeded.current = true;
      seed.mutate();
    }
  }, [categories.data, seed]);

  return (
    <div className="flex flex-col gap-4">
      <h2 className="text-lg font-semibold">{t("setup.categories.title")}</h2>
      <CategoryEditor
        categories={categories.data ?? []}
        onCreate={(c) => create.mutate(c)}
        onUpdate={(id, patch) => update.mutate({ id, patch })}
        onArchive={(id) => archive.mutate(id)}
        onReorder={(ids) => reorder.mutate(ids)}
      />
      <div className="flex items-center gap-2">
        <Button type="button" onClick={onDone}>
          {t("common.continue")}
        </Button>
        <Button type="button" variant="ghost" onClick={onSkip}>
          {t("common.skip")}
        </Button>
        <Button type="button" variant="ghost" onClick={onFinishLater}>
          {t("common.finishLater")}
        </Button>
      </div>
    </div>
  );
}
