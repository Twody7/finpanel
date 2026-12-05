import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { api, unwrap } from "@/shared/api/client";
import { useToast } from "@/shared/ui/Toast";
import { errorMessage } from "@/shared/api/errorMessage";
import type { components } from "@/shared/api/schema";

type S = components["schemas"];
export type Tracker = S["TrackerOut"];
export type TrackerIn = S["TrackerIn"];
export type TrackerPatch = S["TrackerPatch"];
export type TrackerCategoryIn = S["TrackerCategoryIn"];
export type TrackerKind = TrackerIn["kind"];
export type TrackerFollowBy = NonNullable<TrackerIn["follow_by"]>;
export type TrackerFigures = S["TrackerFiguresOut"];
/** What a tracker's page shows: All time, or one counts-in year. */
export type TrackerPeriod = "all" | number;

export const trackerKeys = {
  all: ["trackers"] as const,
  // Under Expenses' key family: every write there (categorising, an entry added by hand)
  // refreshes a tracker's figures with Expenses' own totals.
  figures: (id: string, period: TrackerPeriod) =>
    ["expenses", "tracker", id, String(period)] as const,
};

/** A tracker's totals and chart for a period; the previous period's stay while one loads. */
export const useTrackerFigures = (id: string, period: TrackerPeriod) =>
  useQuery({
    queryKey: trackerKeys.figures(id, period),
    placeholderData: keepPreviousData,
    queryFn: async () =>
      unwrap(
        await api.GET("/trackers/{tracker_id}/figures", {
          params: {
            path: { tracker_id: id },
            query: { period: String(period) },
          },
        }),
      ),
  });

/** The period a tracker's page was last left on, per browser. */
export const trackerPeriodKey = (id: string) => `finpanel.trackerPeriod.${id}`;

export function readTrackerPeriod(id: string): TrackerPeriod | undefined {
  try {
    const v = localStorage.getItem(trackerPeriodKey(id));
    if (v === "all") return "all";
    return v && /^\d{4}$/.test(v) ? Number(v) : undefined;
  } catch {
    return undefined;
  }
}

export function writeTrackerPeriod(id: string, period: TrackerPeriod) {
  try {
    localStorage.setItem(trackerPeriodKey(id), String(period));
  } catch {
    /* storage unavailable: the page opens on All time */
  }
}

/** The id a tracker page writes on mount (per browser), so the menu's Trackers link opens
 *  the tracker last looked at. */
export const lastTrackerKey = "finpanel.lastTracker";

export const useTrackers = (
  includeArchived = false,
  opts: { enabled?: boolean } = {},
) =>
  useQuery({
    enabled: opts.enabled ?? true,
    queryKey: [...trackerKeys.all, includeArchived],
    queryFn: async () =>
      unwrap(
        await api.GET("/trackers", {
          params: { query: { include_archived: includeArchived } },
        }),
      ),
  });

/** A tracker's name by id, archived ones included; undefined until known. Asks nothing without an id. */
export const useTrackerName = (id: string | null | undefined) =>
  useTrackers(true, { enabled: !!id }).data?.find((tr) => tr.id === id)?.name;

export function readLastTracker(): string | null {
  try {
    return localStorage.getItem(lastTrackerKey);
  } catch {
    return null;
  }
}

export function writeLastTracker(id: string) {
  try {
    localStorage.setItem(lastTrackerKey, id);
  } catch {
    /* storage unavailable: the menu opens the first tracker */
  }
}

/** Where the menu's Trackers link goes: the last-viewed tracker while it is still active,
 *  else the first active one by sort order; null when there is none. */
export function trackerHref(
  trackers: Tracker[],
  lastId: string | null,
): string | null {
  const active = trackers
    .filter((tr) => !tr.archived_at)
    .sort((a, b) => a.sort_order - b.sort_order);
  const target = active.find((tr) => tr.id === lastId) ?? active[0];
  return target ? `/trackers/${target.id}` : null;
}

export function useTrackerMutations() {
  const qc = useQueryClient();
  const { t } = useTranslation();
  const toast = useToast();
  // A tracker's figures and entries are reads of Expenses' data, so both refresh.
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: trackerKeys.all });
    void qc.invalidateQueries({ queryKey: ["expenses"] });
  };
  const done = () => {
    toast.push({ kind: "success", message: t("common.saved") });
    refresh();
  };
  const restore = useMutation({
    mutationFn: async (id: string) =>
      unwrap(
        await api.POST("/trackers/{tracker_id}/restore", {
          params: { path: { tracker_id: id } },
        }),
      ),
    onSuccess: done,
  });
  return {
    restore,
    create: useMutation({
      mutationFn: async (b: TrackerIn) =>
        unwrap(await api.POST("/trackers", { body: b })),
      onSuccess: (made) => {
        toast.push({
          kind: "success",
          message: t("trackers.admin.added", { name: made.name }),
        });
        refresh();
      },
    }),
    // No toast of its own: Admin's Details card says "Saved", the counting switches say it
    // to a screen reader only (the switch is the feedback).
    update: useMutation({
      mutationFn: async ({ id, patch }: { id: string; patch: TrackerPatch }) =>
        unwrap(
          await api.PATCH("/trackers/{tracker_id}", {
            params: { path: { tracker_id: id } },
            body: patch,
          }),
        ),
      onSuccess: refresh,
    }),
    archive: useMutation({
      mutationFn: async (id: string) =>
        unwrap(
          await api.POST("/trackers/{tracker_id}/archive", {
            params: { path: { tracker_id: id } },
          }),
        ),
      // Reversible, so an Undo in the toast rather than a confirm dialog.
      onSuccess: (archived, id) => {
        toast.push({
          kind: "success",
          message: t("trackers.admin.archived", { name: archived.name }),
          action: {
            label: t("common.undo"),
            // From a toast, so a refusal is a toast too.
            onClick: () =>
              restore.mutate(id, {
                onError: (e) =>
                  toast.push({ kind: "error", message: errorMessage(e, t) }),
              }),
          },
        });
        refresh();
      },
    }),
    // For a tracker nothing uses: its own accounts are freed first, shown in Expenses again
    // unless `showInExpenses` is false.
    remove: useMutation({
      mutationFn: async ({
        id,
        showInExpenses = true,
      }: {
        id: string;
        name: string;
        showInExpenses?: boolean;
      }) => {
        await api.DELETE("/trackers/{tracker_id}", {
          params: {
            path: { tracker_id: id },
            query: { show_in_expenses: showInExpenses },
          },
        });
      },
      onSuccess: (_data, { name }) => {
        toast.push({
          kind: "success",
          message: t("trackers.admin.deleted", { name }),
        });
        refresh();
      },
    }),
    reorder: useMutation({
      mutationFn: async (ids: string[]) => {
        await api.PUT("/trackers/order", { body: { ids } });
      },
      onSuccess: refresh,
    }),
  };
}

/** What giving `accountId` to the tracker would clear: its entries in other categories. */
export async function fetchAccountPreview(
  trackerId: string,
  accountId: string,
) {
  return unwrap(
    await api.GET("/trackers/{tracker_id}/accounts/{account_id}/preview", {
      params: { path: { tracker_id: trackerId, account_id: accountId } },
    }),
  );
}

/** How many entries and rules bringing `categoryId` in would move; off until one is chosen. */
export const useBringInPreview = (trackerId: string, categoryId: string) =>
  useQuery({
    enabled: !!categoryId,
    queryKey: [...trackerKeys.all, trackerId, "bring-in", categoryId],
    queryFn: async () =>
      unwrap(
        await api.GET("/trackers/{tracker_id}/bring-in/{category_id}", {
          params: {
            path: { tracker_id: trackerId, category_id: categoryId },
          },
        }),
      ),
  });

/** Admin's writes to a tracker's categories and own accounts. Each refreshes the trackers
 *  (their counts), the categories, the accounts and Expenses' reads, which all move with it. */
export function useTrackerSetup(trackerId: string) {
  const qc = useQueryClient();
  const refresh = () => {
    for (const key of [
      trackerKeys.all,
      ["categories"],
      ["accounts"],
      ["expenses"],
    ])
      void qc.invalidateQueries({ queryKey: key });
  };
  return {
    refresh,
    addCategory: useMutation({
      mutationFn: async (b: Omit<TrackerCategoryIn, "tracker_id">) =>
        unwrap(
          await api.POST("/trackers/{tracker_id}/categories", {
            params: { path: { tracker_id: trackerId } },
            body: b,
          }),
        ),
      onSuccess: refresh,
    }),
    reorderCategories: useMutation({
      mutationFn: async (ids: string[]) => {
        await api.PUT("/categories/order", {
          params: { query: { tracker_id: trackerId } },
          body: { ids },
        });
      },
      onSuccess: refresh,
    }),
    addAccount: useMutation({
      mutationFn: async (accountId: string) =>
        unwrap(
          await api.POST("/trackers/{tracker_id}/accounts", {
            params: { path: { tracker_id: trackerId } },
            body: { account_id: accountId },
          }),
        ),
      onSuccess: refresh,
    }),
    removeAccount: useMutation({
      mutationFn: async ({
        accountId,
        showInExpenses,
      }: {
        accountId: string;
        showInExpenses: boolean;
      }) => {
        await api.DELETE("/trackers/{tracker_id}/accounts/{account_id}", {
          params: {
            path: { tracker_id: trackerId, account_id: accountId },
            query: { show_in_expenses: showInExpenses },
          },
        });
      },
      onSuccess: refresh,
    }),
    bringIn: useMutation({
      mutationFn: async (b: { category_id: string; keep_counting: boolean }) =>
        unwrap(
          await api.POST("/trackers/{tracker_id}/bring-in", {
            params: { path: { tracker_id: trackerId } },
            body: b,
          }),
        ),
      onSuccess: refresh,
    }),
  };
}
