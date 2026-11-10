import {
  type QueryClient,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { DEFAULT_PAGES } from "@/app/navigation";
import { useSetting } from "@/features/settings/useSettings";
import { api, unwrap } from "@/shared/api/client";
import { sign } from "@/shared/decimal";
import type { components } from "@/shared/api/schema";

type S = components["schemas"];
export type Overview = S["OverviewOut"];
export type Group = S["GroupOut"];
export type Line = S["LineOut"];
export type LineAccount = S["LineAccountOut"];
export type Change = S["ChangeOut"];
export type Kind = S["InstrumentOut"]["kind"];
export type Listing = S["ListingOut"];
export type ListingIn = S["ListingIn"];
export type Instrument = S["InstrumentOut"];
export type EntryIn = S["EntryIn"];
export type Entry = S["EntryOut"];
export type Recorded = S["RecordOut"];
export type DeletedEntry = S["DeletedEntryOut-Output"];
export type RecentEntry = S["RecentEntryOut"];
export type OwnerUnits = S["OwnerUnitsOut"];

/** The household's own figures when `owner` is absent; a child's with their id. */
const ownerKey = (owner?: string) => owner ?? "household";
const ownerQuery = (owner?: string) => (owner ? { owner } : undefined);

export const investmentsKeys = {
  all: ["investments"] as const,
  /** Every owner's overview: the page's, the Accounts tab's line and Home's tile share it. */
  overviews: ["investments", "overview"] as const,
  overview: (owner?: string) =>
    ["investments", "overview", ownerKey(owner)] as const,
  entries: (instrumentId: string, owner?: string) =>
    ["investments", "entries", instrumentId, ownerKey(owner)] as const,
  search: (q: string, coins: boolean) =>
    ["investments", "search", q, coins ? "all" : "listings"] as const,
  /** Under "entries", so every save, delete, undo and restore refreshes them too. */
  recent: (owner: string | undefined, limit: number) =>
    ["investments", "entries", "recent", ownerKey(owner), limit] as const,
  allTrades: (owner?: string) =>
    ["investments", "entries", "recent", ownerKey(owner), "all"] as const,
  /** Under "entries" too: a save changes who holds what. */
  owners: (instrumentId: string, accountId: string) =>
    ["investments", "entries", "owners", instrumentId, accountId] as const,
};

/** How often the page reads the overview again: prices arrive on their own during the day. */
const REFRESH_MS = 60_000;

/**
 * Holdings by kind, their value and change; refreshed every minute and on focus, in place.
 * `enabled` follows the Investments page on screens outside it (the Accounts tab, Home);
 * `retry: false` where a screen waits on the read and a failure only drops a figure.
 */
export const useOverview = (
  owner?: string,
  opts: { enabled?: boolean; retry?: false } = {},
) =>
  useQuery({
    enabled: opts.enabled ?? true,
    ...(opts.retry === false ? { retry: false } : {}),
    queryKey: investmentsKeys.overview(owner),
    queryFn: async () =>
      unwrap(
        await api.GET("/investments/overview", {
          params: { query: ownerQuery(owner) },
        }),
      ),
    refetchInterval: REFRESH_MS,
    refetchOnWindowFocus: true,
  });

/** The Investments page is on: screens outside it (the Accounts tab, Home) read its figures
 *  only then. */
export const useInvestmentsPageOn = () =>
  useSetting<string[]>("navigation.enabled_pages", DEFAULT_PAGES).includes(
    "investments",
  );

/**
 * What each account holds in investments, in the household's currency, while the page is on:
 * the household's own units only (children never show on household screens). Shares the
 * page's cached overview. An account in a child's name (`owner`) reads that child's overview
 * instead, where it is one of the accounts in their name: the line stays when the account is
 * given away.
 */
/**
 * Whether the account holds units of a line no price has reached (worth nothing in the
 * overview's figures, yet held): a crypto wallet holding only such coins says so rather than
 * "No coins yet".
 */
export function holdsUnpriced(overview: Overview, accountId: string): boolean {
  return overview.groups.some((g) =>
    g.lines.some(
      (l) =>
        l.value == null &&
        !l.sold_out &&
        l.accounts.some((a) => a.account_id === accountId && sign(a.units) > 0),
    ),
  );
}

export function useAccountInvestments(owner?: string | null) {
  return useAccountWorth(owner).investments;
}

/**
 * `useAccountInvestments` with where its read stands: `off` while the Investments page is off
 * (nothing is asked), `loading` until the overview first arrives, `error` when it couldn't be
 * read, `ready` once it is. A crypto wallet's row needs all four: its worth is its only figure.
 */
export function useAccountWorth(owner?: string | null) {
  const on = useInvestmentsPageOn();
  const overview = useOverview(owner ?? undefined, { enabled: on });
  const status: "off" | "loading" | "error" | "ready" = !on
    ? "off"
    : overview.data
      ? "ready"
      : overview.isError
        ? "error"
        : "loading";
  if (status !== "ready" || !overview.data)
    return { status, investments: undefined };
  const data = overview.data;
  const { currency, accounts, owned_accounts } = data;
  return {
    status,
    investments: {
      currency,
      unpriced: (accountId: string) => holdsUnpriced(data, accountId),
      value: (accountId: string) =>
        owner
          ? owned_accounts.find((a) => a.account_id === accountId)
              ?.holdings_value
          : accounts.find((a) => a.account_id === accountId)?.value,
    },
  };
}

/**
 * Listings matching a name, ticker or ISIN; the API needs at least two characters. Without
 * `coins`, exchange listings only: Yahoo alone is asked, never CoinGecko (the import's
 * review, Ruling 92).
 */
export const useSearch = (q: string, coins = true) =>
  useQuery({
    queryKey: investmentsKeys.search(q, coins),
    queryFn: async () =>
      unwrap(
        await api.GET("/investments/search", {
          params: { query: coins ? { q } : { q, coins: false } },
        }),
      ),
    enabled: q.trim().length >= 2,
    // A search answer stays good for the dialog's life: the sources are rate-limited.
    staleTime: 5 * 60_000,
    // The previous results stay until new ones arrive.
    placeholderData: (previous) => previous,
  });

/** An instrument's entries, newest first, for History. */
export const useEntries = (
  instrumentId: string,
  owner?: string,
  opts: { enabled?: boolean } = {},
) =>
  useQuery({
    enabled: opts.enabled ?? true,
    queryKey: investmentsKeys.entries(instrumentId, owner),
    queryFn: async () =>
      unwrap(
        await api.GET("/investments/instruments/{instrument_id}/entries", {
          params: {
            path: { instrument_id: instrumentId },
            query: ownerQuery(owner),
          },
        }),
      ),
  });

/**
 * Who holds what of an instrument in one of the household's accounts: the household's units
 * and each child's (none while children's savings is off), for Edit units' rows.
 */
export const useOwnerUnits = (instrumentId: string, accountId: string) =>
  useQuery({
    queryKey: investmentsKeys.owners(instrumentId, accountId),
    queryFn: async () =>
      unwrap(
        await api.GET("/investments/instruments/{instrument_id}/owners", {
          params: {
            path: { instrument_id: instrumentId },
            query: { account_id: accountId },
          },
        }),
      ),
    enabled: accountId !== "",
    // Read afresh each time the dialog opens, and kept no longer than it is open: its rows
    // start from what is held now, never from a copy older than a change made since.
    refetchOnMount: "always",
    gcTime: 0,
    // A failure is said with a Retry: the rows can't be filled without it.
    retry: false,
  });

/** How many buys and sales a page of "See all history" lists. */
export const ALL_TRADES_PAGE = 50;

const recentPage = async (
  owner: string | undefined,
  limit: number,
  before?: string,
) =>
  unwrap(
    await api.GET("/investments/entries/recent", {
      params: {
        query: { ...ownerQuery(owner), limit, ...(before ? { before } : {}) },
      },
    }),
  );

/**
 * The owner's last `limit` buys and sales across instruments, newest first; `next` is set
 * when there are more.
 */
export const useRecentEntries = (owner: string | undefined, limit = 4) =>
  useQuery({
    queryKey: investmentsKeys.recent(owner, limit),
    queryFn: () => recentPage(owner, limit),
  });

/** Every buy and sale of the owner, newest first, 50 at a time ("Show more"). */
export const useAllTrades = (owner: string | undefined) =>
  useInfiniteQuery({
    queryKey: investmentsKeys.allTrades(owner),
    queryFn: ({ pageParam }) =>
      recentPage(owner, ALL_TRADES_PAGE, pageParam ?? undefined),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next,
  });

/**
 * Everything an entry can change: the overview (and with it the Accounts tab's and Home's
 * figures), the entries, and the accounts' cash. Never the searches: their sources are
 * rate-limited and an entry changes none of their answers.
 */
export function refreshAfterEntry(qc: QueryClient) {
  return Promise.all([
    qc.invalidateQueries({ queryKey: investmentsKeys.overviews }),
    qc.invalidateQueries({ queryKey: ["investments", "entries"] }),
    qc.invalidateQueries({ queryKey: ["accounts"] }),
  ]);
}

/** The household's instrument for a listing, created on first use. */
export const useCreateInstrument = () =>
  useMutation({
    mutationFn: async (body: ListingIn) =>
      unwrap(await api.POST("/investments/instruments", { body })),
  });

/**
 * A buy, a sale or a unit edit. No toasts here: the dialog says what was saved, with its Undo
 * (`useDeleteEntry`). Callers use `mutateAsync`.
 */
export function useRecordEntry() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (body: EntryIn) =>
      unwrap(await api.POST("/investments/entries", { body })),
    onSuccess: () => refreshAfterEntry(qc),
  });
}

/**
 * Deletes an entry, from `owner`'s view (the household's when absent); the answer is the
 * snapshot `useRestoreEntry` puts back on Undo.
 */
export function useDeleteEntry(owner?: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) =>
      unwrap(
        await api.DELETE("/investments/entries/{entry_id}", {
          params: { path: { entry_id: id }, query: ownerQuery(owner) },
        }),
      ),
    onSuccess: () => refreshAfterEntry(qc),
  });
}

/** Undo of a delete: the entry comes back under its own id, its cash move included. */
export function useRestoreEntry(owner?: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (body: DeletedEntry) =>
      unwrap(
        await api.POST("/investments/entries/restore", {
          params: { query: ownerQuery(owner) },
          body,
        }),
      ),
    onSuccess: () => refreshAfterEntry(qc),
  });
}

/**
 * Undo of a save: every entry it wrote (a buy shared with children writes one per owner) goes
 * in one call, and the cash it moved goes back once (Ruling 54).
 */
export function useUndoSave(owner?: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (entryIds: string[]) =>
      unwrap(
        await api.POST("/investments/entries/undo", {
          params: { query: ownerQuery(owner) },
          body: { entry_ids: entryIds },
        }),
      ),
    onSuccess: () => refreshAfterEntry(qc),
  });
}

/**
 * What recording `body` would do, from the server's own dry-run: the units the account will
 * hold and the cash before and after, converted as the save converts it. The only source of
 * the form's cash and FX figures. Null `body` asks nothing; the previous answer stays shown
 * while the next one loads.
 */
export const usePreview = (body: EntryIn | null) =>
  useQuery({
    queryKey: ["investments", "preview", body] as const,
    queryFn: async () =>
      unwrap(await api.POST("/investments/entries/preview", { body: body! })),
    enabled: body !== null,
    placeholderData: (previous) => previous,
    // A refusal is an answer (the save would be refused the same way), not a hiccup.
    retry: false,
  });

/** Choose another market: everything held of the instrument moves to the listing. */
export function useRelist() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (body: S["RelistIn"]) =>
      unwrap(await api.POST("/investments/holdings/relist", { body })),
    onSuccess: () => refreshAfterEntry(qc),
  });
}
