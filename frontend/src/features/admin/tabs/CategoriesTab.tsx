import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/shared/ui/Button";
import { CARD, CARD_PADDING, Card, SectionHeader } from "@/shared/ui/Card";
import { Dialog } from "@/shared/ui/Dialog";
import { useContentAtLeast } from "@/shared/contentWidth";
import { TableSkeleton } from "@/shared/ui/TableSkeleton";
import { errorMessage } from "@/shared/api/errorMessage";
import { CategoryDetails } from "@/features/categories/CategoryDetails";
import { CategoryEditor } from "@/features/categories/CategoryEditor";
import {
  useCategories,
  useCategoryMutations,
} from "@/features/categories/useCategories";

/** `linkedId`: a category the URL names (`?category=`): selected, scrolled to, its unit focused. */
export function CategoriesTab({ linkedId }: { linkedId?: string }) {
  const { t } = useTranslation();
  // Archived ones included: the editor lists them in its own section with a Restore button.
  const categories = useCategories(true);
  const { create, update, archive, restore, remove, reorder, seed } =
    useCategoryMutations();
  const [error, setError] = useState<string | null>(null);
  // The panel needs the room beside the list; narrower, each row opens it in a dialog. The
  // page column decides (65rem: what the old 1280px viewport rule left beside the pinned
  // sidebar), so a docked guide panel narrowing it brings the dialogs back.
  const wide = useContentAtLeast(65, "(min-width: 1280px)");
  const [picked, setPicked] = useState<string | undefined>(linkedId);
  const [dialogId, setDialogId] = useState<string>();
  const all = categories.data ?? [];
  const active = all.filter((c) => c.archived_at === null);
  // Never an empty panel: the first category until another is picked.
  const selected = active.find((c) => c.id === picked) ?? active[0];
  const inDialog = all.find((c) => c.id === dialogId);
  // The selected row going away (archived, deleted) hands the panel to its neighbour.
  const handOff = (id: string) => {
    if (id !== selected?.id) return;
    const at = active.findIndex((c) => c.id === id);
    setPicked((active[at + 1] ?? active[at - 1])?.id);
  };

  const onSuccess = () => setError(null);
  const onError = (err: unknown) => setError(errorMessage(err, t));

  // Without this the first paint is the empty state, identical to a household that
  // genuinely has no categories. Shaped like the list card it stands in for.
  if (categories.isPending)
    return (
      <Card className="flex max-w-4xl flex-col gap-3">
        <SectionHeader title={t("categories.title")} />
        <TableSkeleton />
      </Card>
    );

  const editor = (
    <CategoryEditor
      framed
      categories={all}
      onCreate={(c) =>
        create.mutate(c, {
          onSuccess: (made) => {
            onSuccess();
            setPicked(made.id);
          },
          onError,
        })
      }
      onUpdate={(id, patch) =>
        update.mutate({ id, patch }, { onSuccess, onError })
      }
      onArchive={(id) => {
        handOff(id);
        archive.mutate(id, { onSuccess, onError });
      }}
      onRestore={(id) => restore.mutate(id, { onSuccess, onError })}
      onDelete={(id) => {
        handOff(id);
        remove.mutate(id, { onSuccess, onError });
      }}
      onReorder={(ids) => reorder.mutate(ids, { onSuccess, onError })}
      focusUnitId={
        linkedId && active.some((c) => c.id === linkedId) ? linkedId : undefined
      }
      selectedId={wide ? selected?.id : undefined}
      onSelect={wide ? setPicked : undefined}
      onDetails={wide ? undefined : setDialogId}
      // Rendered in the list card's empty state, not bare on the page background.
      emptyAction={
        all.length === 0 ? (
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
  );

  return (
    // A list and the details of its picked row - not peer cards, so not CardRow: the long
    // list would stretch the short panel into an empty box. The panel stays in view while
    // the list scrolls. Two columns exactly when the panel shows (`wide`, measured), or a
    // narrowed page column would keep an empty 24rem one.
    <div
      className={`grid items-start gap-6 ${wide ? "grid-cols-[minmax(0,1fr)_24rem] 2xl:grid-cols-[minmax(0,56rem)_minmax(24rem,1fr)]" : ""}`}
    >
      {editor}
      {wide && selected && (
        <section
          aria-label={t("categories.details.button", { name: selected.name })}
          className={`${CARD} ${CARD_PADDING} sticky top-6`}
        >
          <CategoryDetails category={selected} categories={all} />
        </section>
      )}
      <Dialog
        open={!!inDialog}
        onClose={() => setDialogId(undefined)}
        size="md"
        title={inDialog ? `${inDialog.emoji} ${inDialog.name}` : ""}
      >
        {inDialog && (
          <CategoryDetails
            category={inDialog}
            categories={all}
            heading={false}
          />
        )}
      </Dialog>
    </div>
  );
}
