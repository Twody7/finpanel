import { useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { Alert } from "@/shared/ui/Alert";
import { Button } from "@/shared/ui/Button";
import { Dialog } from "@/shared/ui/Dialog";
import { Select } from "@/shared/ui/Select";
import { Skeleton } from "@/shared/ui/Skeleton";
import { useToast } from "@/shared/ui/Toast";
import { errorMessage } from "@/shared/api/errorMessage";
import type { Category } from "@/features/categories/useCategories";
import { useBringInPreview, useTrackerSetup, type Tracker } from "../api";
import { categoryKindsOf, countedField, kindOf, sideOfCategory } from "./kinds";

const label = (c: Pick<Category, "emoji" | "name">) => `${c.emoji} ${c.name}`;

/** Follow a household category under the tracker: its entries and rules move to a tracker
 *  category of the same name. The preview and the button are the confirmation (no Undo). */
export function BringInDialog({
  open,
  onClose,
  tracker,
  trackers,
  categories,
}: {
  open: boolean;
  onClose: () => void;
  tracker: Tracker;
  trackers: Tracker[];
  /** Every category, household and trackers', archived ones included. */
  categories: Category[];
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const { bringIn } = useTrackerSetup(tracker.id);
  const [chosen, setChosen] = useState("");
  const [keep, setKeep] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const keepHintId = useId();
  useEffect(() => {
    if (!open) return;
    setChosen("");
    setKeep(true);
    setError(null);
  }, [open]);
  const preview = useBringInPreview(tracker.id, open ? chosen : "");

  const kinds: string[] = categoryKindsOf(kindOf(tracker));
  // The household categories of a kind this tracker has. Utilities and categories some
  // tracker counts in stay listed, held, with the reason beside them.
  const countedBy = new Map<string, string>();
  for (const tr of trackers) {
    if (tr.income_counted_in) countedBy.set(tr.income_counted_in, tr.name);
    if (tr.spending_counted_in) countedBy.set(tr.spending_counted_in, tr.name);
  }
  const offered = categories.filter(
    (c) => c.tracker_id === null && !c.archived_at && kinds.includes(c.kind),
  );
  const options = offered.map((c) => {
    const by = countedBy.get(c.id);
    const suffix = c.is_utility
      ? ` ${t("trackers.bringIn.utility")}`
      : by
        ? ` ${t("trackers.bringIn.countedIn", { name: by })}`
        : "";
    return {
      value: c.id,
      label: `${label(c)}${suffix}`,
      disabled: c.is_utility || !!by,
    };
  });
  const category = offered.find((c) => c.id === chosen);
  const side = category ? sideOfCategory(category.kind) : undefined;
  const counted = side ? tracker[countedField(side)] : null;
  const under = categories.find((c) => c.id === counted);
  // Ticked, the category becomes the side's counted-in, so all of the tracker's spending (or
  // income) counts under it, not just these entries. Expenses' figures only stay as they are
  // when it has nothing else on that side: no own account (its entries count, categorised or
  // not) and no other category of that kind in use.
  const others =
    !!side &&
    (tracker.account_ids.length > 0 ||
      categories.some(
        (c) =>
          c.tracker_id === tracker.id &&
          c.in_use &&
          sideOfCategory(c.kind) === side,
      ));
  const ready = !!category && preview.isSuccess && !preview.isFetching;

  const moves = (p: { entries: number; rules: number }) =>
    p.entries === 0 && p.rules === 0
      ? t("trackers.bringIn.nothing")
      : t("trackers.bringIn.moves", {
          entries: t("trackers.bringIn.entries", { count: p.entries }),
          rules: t("trackers.bringIn.rules", { count: p.rules }),
          name: tracker.name,
        });

  return (
    <Dialog
      open={open}
      onClose={onClose}
      size="md"
      title={t("trackers.bringIn.title")}
      closeDisabled={bringIn.isPending}
    >
      {open && (
        <form
          className="flex flex-col gap-5"
          onSubmit={(e) => {
            e.preventDefault();
            if (!category || !preview.data) return;
            const counts = preview.data;
            setError(null);
            bringIn.mutate(
              { category_id: category.id, keep_counting: keep },
              {
                onSuccess: () => {
                  toast.push({
                    kind: "success",
                    message: t("trackers.bringIn.done", {
                      category: label(category),
                      entries: t("trackers.bringIn.entries", {
                        count: counts.entries,
                      }),
                      rules: t("trackers.bringIn.rules", {
                        count: counts.rules,
                      }),
                    }),
                  });
                  onClose();
                },
                onError: (err) => setError(errorMessage(err, t)),
              },
            );
          }}
        >
          <Select
            label={t("trackers.bringIn.category")}
            hint={t("trackers.bringIn.categoryHint")}
            className="w-full max-w-sm"
            value={chosen}
            onChange={(e) => setChosen(e.target.value)}
            options={[
              { value: "", label: t("trackers.bringIn.choose") },
              ...options,
            ]}
          />
          {category && (
            // Holds its height while loading, so nothing below moves as the counts arrive.
            <div role="status" className="flex min-h-12 flex-col gap-1 text-sm">
              {preview.isSuccess ? (
                <>
                  <p>{moves(preview.data)}</p>
                  <p className="text-text-muted">
                    {t("trackers.bringIn.stays", { category: label(category) })}
                  </p>
                </>
              ) : preview.isError ? (
                <p className="text-danger">{errorMessage(preview.error, t)}</p>
              ) : (
                <>
                  <Skeleton className="h-4 w-3/4" />
                  <Skeleton className="h-4 w-1/2" />
                </>
              )}
            </div>
          )}
          {category &&
            side &&
            (under ? (
              <p className="text-sm text-text-muted">
                {t(`trackers.bringIn.alreadyCounted.${side}`, {
                  under: label(under),
                  category: label(category),
                })}
              </p>
            ) : (
              <div className="flex flex-col gap-1">
                <label className="flex cursor-pointer items-center gap-2 text-sm font-medium">
                  <input
                    type="checkbox"
                    checked={keep}
                    aria-describedby={keepHintId}
                    onChange={(e) => setKeep(e.target.checked)}
                  />
                  {t("trackers.bringIn.keep")}
                </label>
                <p id={keepHintId} className="pl-6 text-xs text-text-muted">
                  {t(
                    keep
                      ? `trackers.bringIn.${others ? "keepOnAll" : "keepOn"}.${side}`
                      : "trackers.bringIn.keepOff",
                    {
                      category: label(category),
                    },
                  )}
                </p>
              </div>
            ))}
          {error && (
            <Alert tone="danger" role="alert">
              {error}
            </Alert>
          )}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={onClose}>
              {t("common.cancel")}
            </Button>
            <Button type="submit" disabled={!ready} loading={bringIn.isPending}>
              {t("trackers.bringIn.submit")}
            </Button>
          </div>
        </form>
      )}
    </Dialog>
  );
}
