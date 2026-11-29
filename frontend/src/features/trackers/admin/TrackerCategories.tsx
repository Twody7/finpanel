import { useState, type Ref } from "react";
import { useTranslation } from "react-i18next";
import { errorMessage } from "@/shared/api/errorMessage";
import { CategoryEditor } from "@/features/categories/CategoryEditor";
import {
  useCategoryMutations,
  type Category,
} from "@/features/categories/useCategories";
import { useTrackerSetup, type Tracker } from "../api";
import { BringInDialog } from "./BringInDialog";
import { categoryKindsOf, kindOf } from "./kinds";

/** Admin → Categories' editor, held to one tracker: its kinds only, never utilities, plus
 *  "Bring in from household". */
export function TrackerCategories({
  tracker,
  trackers,
  categories,
  addButtonRef,
}: {
  tracker: Tracker;
  /** Every tracker: Bring in can't take a category another one counts in. */
  trackers: Tracker[];
  /** Every category, household and trackers', archived ones included. */
  categories: Category[];
  addButtonRef?: Ref<HTMLButtonElement>;
}) {
  const { t } = useTranslation();
  const { update, archive, restore, remove } = useCategoryMutations();
  const setup = useTrackerSetup(tracker.id);
  const [error, setError] = useState<string | null>(null);
  const [bringing, setBringing] = useState(false);
  const mine = categories.filter((c) => c.tracker_id === tracker.id);
  // The tracker's counts (its row in the list) move with every change here.
  const onSuccess = () => {
    setError(null);
    setup.refresh();
  };
  const onError = (e: unknown) => setError(errorMessage(e, t));

  return (
    <>
      <CategoryEditor
        framed
        title={t("trackers.admin.categories")}
        categories={mine}
        utility={false}
        kinds={categoryKindsOf(kindOf(tracker))}
        // Add tracker is this screen's primary.
        addVariant="secondary"
        addButtonRef={addButtonRef}
        bringIn={{
          label: t("trackers.bringIn.button"),
          onClick: () => setBringing(true),
        }}
        emptyAdd
        emptyTitle={t("trackers.admin.categoriesEmpty")}
        emptyBody={t("trackers.admin.categoriesEmptyBody", {
          name: tracker.name,
        })}
        onCreate={(c) =>
          setup.addCategory.mutate(
            { name: c.name, emoji: c.emoji, kind: c.kind, is_utility: false },
            { onSuccess, onError },
          )
        }
        onUpdate={(id, patch) =>
          update.mutate({ id, patch }, { onSuccess, onError })
        }
        onArchive={(id) => archive.mutate(id, { onSuccess, onError })}
        onRestore={(id) => restore.mutate(id, { onSuccess, onError })}
        onDelete={(id) => remove.mutate(id, { onSuccess, onError })}
        onReorder={(ids) =>
          setup.reorderCategories.mutate(ids, { onSuccess, onError })
        }
        error={error}
      />
      <BringInDialog
        open={bringing}
        onClose={() => setBringing(false)}
        tracker={tracker}
        trackers={trackers}
        categories={categories}
      />
    </>
  );
}
