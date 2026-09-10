import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/shared/ui/Button";
import { errorMessage } from "@/shared/api/errorMessage";
import {
  useCategories,
  useCategoryMutations,
} from "@/features/categories/useCategories";
import { CategoryEditor } from "@/features/categories/CategoryEditor";

type Props = {
  onDone: () => void;
  onSkip: () => void;
  onFinishLater: () => void;
  /** Absent on the first editable step (the account step before it cannot be redone). */
  onBack?: () => void;
};

export function CategoriesStep({
  onDone,
  onSkip,
  onFinishLater,
  onBack,
}: Props) {
  const { t } = useTranslation();
  // Archived ones included: the editor lists them in its own section with a Restore button.
  const categories = useCategories(true);
  const { create, update, archive, restore, reorder, seed } =
    useCategoryMutations();
  const seeded = useRef(false);
  const [error, setError] = useState<string | null>(null);

  const onSuccess = () => setError(null);
  const onError = (err: unknown) => setError(errorMessage(err, t));

  useEffect(() => {
    if (!seeded.current && categories.data && categories.data.length === 0) {
      seeded.current = true;
      seed.mutate(undefined, {
        onError: (err) => setError(errorMessage(err, t)),
      });
    }
  }, [categories.data, seed, t]);

  return (
    <div className="flex flex-col gap-4">
      <h2 className="text-lg font-semibold">{t("setup.categories.title")}</h2>
      <CategoryEditor
        categories={categories.data ?? []}
        onCreate={(c) => create.mutate(c, { onSuccess, onError })}
        onUpdate={(id, patch) =>
          update.mutate({ id, patch }, { onSuccess, onError })
        }
        onArchive={(id) => archive.mutate(id, { onSuccess, onError })}
        onRestore={(id) => restore.mutate(id, { onSuccess, onError })}
        onReorder={(ids) => reorder.mutate(ids, { onSuccess, onError })}
      />
      {error && (
        <p role="alert" className="text-sm text-negative">
          {error}
        </p>
      )}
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
        {onBack && (
          <Button
            type="button"
            variant="ghost"
            onClick={onBack}
            className="ml-auto"
          >
            ← {t("common.back")}
          </Button>
        )}
      </div>
    </div>
  );
}
