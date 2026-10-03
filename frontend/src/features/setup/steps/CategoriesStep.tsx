import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Alert } from "@/shared/ui/Alert";
import { Button } from "@/shared/ui/Button";
import { WizardActions } from "../WizardActions";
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
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-1">
        <h2 className="text-lg font-semibold tracking-tight text-text">
          {t("setup.categories.title")}
        </h2>
        {/* Sixteen categories appearing by themselves need explaining. */}
        <p className="text-sm text-text-muted">{t("setup.categories.intro")}</p>
      </div>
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
        <Alert tone="danger" role="alert">
          {error}
        </Alert>
      )}
      <WizardActions
        onBack={onBack}
        onSkip={onSkip}
        onFinishLater={onFinishLater}
        primary={
          <Button type="button" onClick={onDone}>
            {t("common.continueOnly")}
          </Button>
        }
      />
    </div>
  );
}
