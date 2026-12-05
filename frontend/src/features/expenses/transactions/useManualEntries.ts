import { useRef } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { useNavigateFn } from "@/app/navigate";
import { useAccounts, type Account } from "@/features/accounts/useAccounts";
import { useTrackers } from "@/features/trackers/api";
import { useLocale } from "@/features/household/useLocale";
import { api, unwrap } from "@/shared/api/client";
import { errorMessage } from "@/shared/api/errorMessage";
import { displayLocale } from "@/shared/format";
import { useToast } from "@/shared/ui/Toast";
import type {
  ManualDeleted,
  ManualEdit,
  ManualEntryIn,
  ManualEntryPatch,
  Txn,
} from "../api";
import { monthName } from "../month";

// Each Save toast has its own Undo, so two saves of one entry must not collapse into one.
// Counted per page, not per dialog: each edit mounts a fresh dialog.
let saves = 0;

/**
 * Whether Expenses shows the account: open, shown in Expenses, and never one synced from an
 * exchange (Kraken's cash and coins come from Kraken; it has no entries, Ruling 112).
 */
export const shownInExpenses = (
  a: Pick<Account, "archived_at" | "in_expenses" | "kind">,
) => !a.archived_at && a.in_expenses && a.kind !== "exchange";

/**
 * The accounts an entry can be added to: those Expenses shows. An entry on any other would
 * leave the list the moment it was added. Undefined until the accounts have loaded.
 */
export function useShownAccounts() {
  const data = useAccounts().data;
  return data?.filter(shownInExpenses);
}

/**
 * Adding, editing and deleting entries added by hand. Each toast's Undo puts back exactly
 * what the write changed: the entry itself and, for an edit or a delete, the outcomes the
 * server cleared or released, from its own snapshots.
 *
 * `month` is the month being viewed: an entry that counts in another one says where it went.
 * A tracker's page passes its period instead (`year`, undefined for All time): an entry that
 * counts in another year says so, and its Show switches the page to that year.
 */
export function useManualEntries(
  month?: string,
  period?: { year?: number; show: (year: number) => void },
) {
  const qc = useQueryClient();
  const toast = useToast();
  const navigate = useNavigateFn();
  const { t, i18n } = useTranslation();
  const words = displayLocale(i18n.language, useLocale());
  // An entry added in Expenses without a date is only on its tracker's page: the toast names it.
  const trackers = useTrackers(true).data;
  // An entry that comes or goes moves the counts, the totals and the list: all of it reads
  // again. Returned, so a caller can wait for the list that no longer holds a deleted row.
  const refresh = () => qc.invalidateQueries({ queryKey: ["expenses"] });
  // A failed Undo stays on screen until dismissed (errors do); a successful one shows no
  // second toast, the list refreshes in place.
  const fail = (e: unknown) =>
    toast.push({ kind: "error", message: errorMessage(e, t) });
  const undone = (write: Promise<unknown>) =>
    void write.then(() => refresh(), fail);
  // A second press on a row whose DELETE is still in flight does nothing.
  const deleting = useRef(new Set<string>());

  const del = async (id: string): Promise<ManualDeleted> =>
    unwrap(
      await api.DELETE("/transactions/{transaction_id}", {
        params: { path: { transaction_id: id } },
      }),
    );
  const patch = async (
    id: string,
    body: ManualEntryPatch,
  ): Promise<ManualEdit> =>
    unwrap(
      await api.PATCH("/transactions/{transaction_id}", {
        params: { path: { transaction_id: id } },
        body,
      }),
    );
  const restore = async (previous: ManualEdit["previous"]) => {
    if (previous.length)
      await api.POST("/transactions/triage/restore", { body: { previous } });
  };

  // No onError on add and edit: the dialog shows the failure in front of the person.
  const add = useMutation({
    mutationFn: async (body: ManualEntryIn): Promise<Txn> =>
      unwrap(await api.POST("/transactions", { body })),
    onSuccess: (entry) => {
      void refresh();
      const undo = {
        label: t("common.undo"),
        onClick: () => undone(del(entry.id)),
      };
      if (!entry.date_known) {
        // No date, no month or year to point at: on its tracker's page it is under No date;
        // from Expenses, Show opens that page (by name, as the month's Show).
        const tracker = period
          ? undefined
          : trackers?.find((tr) => tr.id === entry.tracker_id);
        toast.push({
          kind: "success",
          message: tracker
            ? t("trackers.manual.addedNoDateTo", {
                description: entry.description,
                name: tracker.name,
              })
            : t("trackers.manual.addedNoDate", {
                description: entry.description,
              }),
          dedupeKey: `manual-add-${entry.id}`,
          action: undo,
          secondaryAction: tracker
            ? {
                label: t("expenses.manual.show"),
                onClick: () =>
                  navigate({
                    to: "/trackers/{-$tab}",
                    params: { tab: tracker.id },
                  }),
              }
            : undefined,
        });
        return;
      }
      if (period) {
        const year = Number(entry.counts_in_month.slice(0, 4));
        const away = period.year !== undefined && year !== period.year;
        toast.push({
          kind: "success",
          message: away
            ? t("trackers.manual.addedTo", {
                description: entry.description,
                period: year,
              })
            : t("expenses.manual.added", { description: entry.description }),
          dedupeKey: `manual-add-${entry.id}`,
          action: undo,
          secondaryAction: away
            ? {
                label: t("expenses.manual.show"),
                onClick: () => period.show(year),
              }
            : undefined,
        });
        return;
      }
      const elsewhere =
        month && entry.counts_in_month !== month
          ? entry.counts_in_month
          : undefined;
      toast.push({
        kind: "success",
        message: elsewhere
          ? t("expenses.manual.addedElsewhere", {
              description: entry.description,
              month: monthName(elsewhere, words),
            })
          : t("expenses.manual.added", { description: entry.description }),
        dedupeKey: `manual-add-${entry.id}`,
        action: undo,
        secondaryAction: elsewhere
          ? {
              label: t("expenses.manual.show"),
              onClick: () =>
                // By name: the toast can outlive the tab it was raised on.
                navigate({
                  to: "/expenses",
                  search: (prev) => ({
                    ...prev,
                    month: elsewhere,
                  }),
                }),
            }
          : undefined,
      });
    },
  });

  const edit = useMutation({
    mutationFn: ({
      id,
      body,
    }: {
      id: string;
      body: Omit<ManualEntryPatch, "undo">;
    }) => patch(id, { ...body, undo: false }),
    onSuccess: (out, { id }) => {
      void refresh();
      const { before } = out;
      // The old fields as a PATCH: an entry that had no date gets none again (its stored day
      // is only when it was added). Flagged as an undo, so the server puts back what was even
      // where a new edit couldn't take the date away (its tracker now followed over time).
      const back: ManualEntryPatch = {
        effective_date:
          before.date_known === false ? null : before.effective_date,
        amount: before.amount,
        description: before.description,
        undo: true,
      };
      const dateTaken = before.date_known !== false && !out.entry.date_known;
      toast.push({
        kind: "success",
        message: t(
          dateTaken ? "trackers.manual.savedNoDate" : "expenses.manual.saved",
          { description: out.entry.description },
        ),
        dedupeKey: `manual-edit-${id}-${++saves}`,
        action: {
          label: t("common.undo"),
          // The old fields first, then any outcome the edit cleared, as the server recorded it.
          onClick: () =>
            undone(patch(id, back).then(() => restore(out.previous))),
        },
      });
    },
  });

  const removal = useMutation({
    mutationFn: (row: Txn) => del(row.id),
    onSuccess: (deleted) => {
      toast.push({
        kind: "success",
        message: t("expenses.manual.deleted", {
          description: deleted.entry.description,
        }),
        dedupeKey: `manual-del-${deleted.entry.id}`,
        action: {
          label: t("common.undo"),
          onClick: () =>
            undone(api.POST("/transactions/undelete", { body: deleted })),
        },
      });
      return refresh();
    },
    onError: fail,
  });

  /**
   * Deletes an entry added by hand: no confirm, the toast's Undo brings it back. Resolves
   * true once the list no longer holds it, false when it failed or was already going.
   */
  async function remove(row: Txn): Promise<boolean> {
    if (deleting.current.has(row.id)) return false;
    deleting.current.add(row.id);
    try {
      await removal.mutateAsync(row);
      return true;
    } catch {
      // Already said: the mutation's onError toasts it.
      return false;
    } finally {
      deleting.current.delete(row.id);
    }
  }

  return { add, edit, remove };
}
