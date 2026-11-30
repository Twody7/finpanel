import { useEffect, useRef, useState } from "react";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { ChevronLeft } from "lucide-react";
import { Button } from "@/shared/ui/Button";
import { Card, SectionHeader } from "@/shared/ui/Card";
import { TableSkeleton } from "@/shared/ui/TableSkeleton";
import { useContentAtLeast } from "@/shared/contentWidth";
import { errorMessage } from "@/shared/api/errorMessage";
import { useAccounts } from "@/features/accounts/useAccounts";
import { useCategories } from "@/features/categories/useCategories";
import { useTrackerMutations, useTrackers, type Tracker } from "../api";
import { TrackerList } from "./TrackerList";
import {
  AddTrackerDialog,
  DeleteTrackerDialog,
  TrackerDetails,
} from "./TrackerDetails";
import { TrackerCategories } from "./TrackerCategories";
import { OwnAccounts } from "./OwnAccounts";
import { CountingCard } from "./CountingCard";

/**
 * Admin → Trackers: the list beside the picked tracker's sections (owner choice 3). Wide,
 * both show; narrow, the list alone until one is picked, then its editor with a way back.
 * The pick is the URL's `?tracker=`, so Back and links (a tracker page's ⚙) land on it.
 */
export function TrackersTab() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { tracker: linked } = useSearch({ strict: false }) as {
    tracker?: string;
  };
  const trackers = useTrackers(true);
  // Household and trackers' categories, archived ones included: the editor lists its own,
  // Bring in and the counting selects the household's.
  const categories = useCategories(true, { includeTrackers: true });
  const accounts = useAccounts();
  const { archive, restore, reorder } = useTrackerMutations();
  // Categories' threshold: the page column, so a docked guide brings the narrow layout back.
  const wide = useContentAtLeast(65, "(min-width: 1280px)");
  const [adding, setAdding] = useState(false);
  const [deleting, setDeleting] = useState<Tracker | null>(null);
  const addCategoryRef = useRef<HTMLButtonElement>(null);
  const [focusAddFor, setFocusAddFor] = useState<string>();
  // Why the list's last reorder or restore failed, and the editor's last archive or restore.
  const [listError, setListError] = useState<string | null>(null);
  const [detailsError, setDetailsError] = useState<string | null>(null);
  const listHandlers = {
    onSuccess: () => setListError(null),
    onError: (e: unknown) => setListError(errorMessage(e, t)),
  };
  const detailsHandlers = {
    onSuccess: () => setDetailsError(null),
    onError: (e: unknown) => setDetailsError(errorMessage(e, t)),
  };

  const all = [...(trackers.data ?? [])].sort(
    (a, b) => a.sort_order - b.sort_order,
  );
  const active = all.filter((tr) => !tr.archived_at);
  const picked = all.find((tr) => tr.id === linked);
  // Wide, never an empty editor: the first active tracker until another is picked.
  const selected = picked ?? (wide ? active[0] : undefined);

  // An error belongs to the tracker it happened on.
  useEffect(() => setDetailsError(null), [selected?.id]);

  // A new tracker's next step is its first category.
  useEffect(() => {
    if (focusAddFor && selected?.id === focusAddFor && addCategoryRef.current) {
      addCategoryRef.current.focus();
      setFocusAddFor(undefined);
    }
  }, [focusAddFor, selected?.id]);

  const select = (id: string | undefined, replace = false) =>
    void navigate({
      to: ".",
      search: (old: Record<string, unknown>) => ({ ...old, tracker: id }),
      replace,
    });
  // The selected tracker going away (archived, deleted) hands the editor to its neighbour.
  const handOff = (gone: Tracker) => {
    if (gone.id !== selected?.id) return;
    const at = active.findIndex((tr) => tr.id === gone.id);
    const next = active[at + 1] ?? active[at - 1];
    select(next && next.id !== gone.id ? next.id : undefined, true);
  };

  if (trackers.isPending || categories.isPending)
    return (
      <Card className="flex max-w-xl flex-col gap-3">
        <SectionHeader title={t("trackers.admin.list")} />
        <TableSkeleton />
      </Card>
    );

  const list = (
    <TrackerList
      trackers={all}
      selectedId={wide ? selected?.id : undefined}
      onAdd={() => setAdding(true)}
      onReorder={(ids) => reorder.mutate(ids, listHandlers)}
      onRestore={(tr) => restore.mutate(tr.id, listHandlers)}
      onDelete={setDeleting}
      error={listError}
    />
  );

  const editor = selected && (
    <div className="flex min-w-0 flex-col gap-6 [container-type:inline-size]">
      {!wide && (
        <Button
          variant="secondary"
          size="sm"
          className="w-fit"
          icon={<ChevronLeft aria-hidden="true" className="h-4 w-4" />}
          onClick={() => select(undefined)}
        >
          {t("trackers.admin.allTrackers")}
        </Button>
      )}
      <TrackerDetails
        key={selected.id}
        tracker={selected}
        categories={(categories.data ?? []).filter(
          (c) => c.tracker_id === selected.id,
        )}
        error={detailsError}
        // The editor moves on only once the archive is done: a refusal keeps it, and says why.
        onArchive={(tr) =>
          archive.mutate(tr.id, {
            onSuccess: () => {
              setDetailsError(null);
              handOff(tr);
            },
            onError: detailsHandlers.onError,
          })
        }
        onRestore={(tr) => restore.mutate(tr.id, detailsHandlers)}
        onDelete={setDeleting}
      />
      {!selected.archived_at && (
        // From a 72rem editor: categories left, accounts and counting stacked right,
        // the last one stretching so the stack ends level with the categories.
        <div className="grid gap-6 [@container(min-width:72rem)]:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
          <TrackerCategories
            key={selected.id}
            tracker={selected}
            trackers={all}
            categories={categories.data ?? []}
            addButtonRef={addCategoryRef}
          />
          <div className="flex min-w-0 flex-col gap-6">
            <OwnAccounts
              key={selected.id}
              tracker={selected}
              accounts={accounts.data ?? []}
            />
            <CountingCard
              tracker={selected}
              categories={categories.data ?? []}
            />
          </div>
        </div>
      )}
    </div>
  );

  return (
    <>
      {wide && editor ? (
        // A list and its picked row's details: not peers, so the list stays at its own
        // height and in view while the editor scrolls.
        <div className="grid grid-cols-[18rem_minmax(0,1fr)] items-start gap-6">
          <div className="sticky top-6">{list}</div>
          {editor}
        </div>
      ) : (
        (editor ?? list)
      )}
      <AddTrackerDialog
        open={adding}
        onClose={() => setAdding(false)}
        onAdded={(made) => {
          setAdding(false);
          setFocusAddFor(made.id);
          select(made.id);
        }}
      />
      <DeleteTrackerDialog
        tracker={deleting}
        onCancel={() => setDeleting(null)}
        onDone={(tr) => {
          setDeleting(null);
          handOff(tr);
        }}
      />
    </>
  );
}
