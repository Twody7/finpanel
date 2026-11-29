import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { api, unwrap } from "@/shared/api/client";
import { useToast } from "@/shared/ui/Toast";
import type { components } from "@/shared/api/schema";

type S = components["schemas"];
export type Tracker = S["TrackerOut"];
export type TrackerIn = S["TrackerIn"];
export type TrackerPatch = S["TrackerPatch"];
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
      onSuccess: done,
    }),
    update: useMutation({
      mutationFn: async ({ id, patch }: { id: string; patch: TrackerPatch }) =>
        unwrap(
          await api.PATCH("/trackers/{tracker_id}", {
            params: { path: { tracker_id: id } },
            body: patch,
          }),
        ),
      onSuccess: done,
    }),
    archive: useMutation({
      mutationFn: async (id: string) =>
        unwrap(
          await api.POST("/trackers/{tracker_id}/archive", {
            params: { path: { tracker_id: id } },
          }),
        ),
      // Reversible, so an Undo in the toast rather than a confirm dialog.
      onSuccess: (_data, id) => {
        toast.push({
          kind: "success",
          message: t("trackers.archived"),
          action: {
            label: t("common.undo"),
            onClick: () => restore.mutate(id),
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
        showInExpenses?: boolean;
      }) => {
        await api.DELETE("/trackers/{tracker_id}", {
          params: {
            path: { tracker_id: id },
            query: { show_in_expenses: showInExpenses },
          },
        });
      },
      onSuccess: done,
    }),
    reorder: useMutation({
      mutationFn: async (ids: string[]) => {
        await api.PUT("/trackers/order", { body: { ids } });
      },
      onSuccess: refresh,
    }),
  };
}
