import {
  queryOptions,
  type QueryClient,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { api, unwrap } from "@/shared/api/client";
import { errorMessage } from "@/shared/api/errorMessage";
import { isHttpsUrl, UnsafeUrlError } from "@/shared/url";
import { useToast } from "@/shared/ui/Toast";
import { useSettingsSchema } from "@/features/settings/useSettings";
import { investmentsKeys } from "@/features/investments/api";
import type { components } from "@/shared/api/schema";
import {
  isProviderMisconfigured,
  isRedirectNotAllowed,
} from "./providerErrors";

export type Account = components["schemas"]["AccountOut"];
export type Connection = components["schemas"]["ConnectionOut"];
export type Bank = components["schemas"]["BankOut"];
export type ManualAccountIn = components["schemas"]["ManualAccountIn"];
export type AccountPatch = components["schemas"]["AccountPatch"];
export type AuthorizationIn = components["schemas"]["AuthorizationIn"];
export type SyncAllOut = components["schemas"]["SyncAllOut"];

/**
 * Whether archiving the account makes finpanel forget a key: a Kraken account that still
 * holds one (the server deletes it as it archives), so the confirmation says so.
 */
export const forgetsKrakenKey = (
  a: Pick<Account, "kind" | "connection_status">,
) => a.kind === "exchange" && a.connection_status !== "revoked";

/**
 * A crypto wallet: a manual account holding coins a person keeps themselves. It never has a
 * balance (the server refuses every write), takes no plan role and is never in Expenses: its
 * worth is what Investments says its coins are worth.
 */
export const isWallet = (a: Pick<Account, "kind" | "manual_kind">) =>
  a.kind === "manual" && a.manual_kind === "crypto_wallet";

const IDLE_POLL_MS = 60000;
const BUSY_POLL_MS = 5000;

/**
 * `boostUntil` is a timestamp: until it passes, poll every 5s instead of every minute.
 * Coming back from a bank, the accounts exist but their first sync has not run, so the
 * balances fill in over the following minutes.
 */
export const useAccounts = (boostUntil = 0) =>
  useQuery({
    queryKey: ["accounts"],
    queryFn: async () => unwrap(await api.GET("/accounts")),
    refetchInterval: () =>
      Date.now() < boostUntil ? BUSY_POLL_MS : IDLE_POLL_MS,
  });

export const useArchivedAccounts = () =>
  useQuery({
    queryKey: ["accounts", "archived"],
    queryFn: async () =>
      unwrap(
        await api.GET("/accounts", {
          params: { query: { include_archived: true } },
        }),
      ),
  });

export type AccountDeletion = components["schemas"]["AccountDeletionOut"];

/**
 * What deleting one account would take with it. Never cached past its dialog: counts that
 * were true when the dialog last closed may not be true when it opens again.
 */
export const accountDeletionQuery = (id: string) =>
  queryOptions({
    queryKey: ["accounts", id, "deletion"],
    queryFn: async () =>
      unwrap(
        await api.GET("/accounts/{account_id}/deletion", {
          params: { path: { account_id: id } },
        }),
      ),
    gcTime: 0,
  });

export type ConnectionDeletion = components["schemas"]["ConnectionDeletionOut"];

/**
 * What disconnecting a bank and deleting all its accounts would take, counted as one set:
 * transfers between two of its own accounts are not "paired with other accounts". Archived
 * accounts are included by the server.
 */
export const connectionDeletionQuery = (id: string) =>
  queryOptions({
    queryKey: ["banking", "connections", id, "deletion"],
    queryFn: async () =>
      unwrap(
        await api.GET("/banking/connections/{connection_id}/deletion", {
          params: { path: { connection_id: id } },
        }),
      ),
    gcTime: 0,
  });

export const useAccountDeletion = (id: string) =>
  useQuery(accountDeletionQuery(id));

export const useConnections = () =>
  useQuery({
    queryKey: ["banking", "connections"],
    queryFn: async () => unwrap(await api.GET("/banking/connections")),
  });

/** Only fetched once a country is chosen: the list is a live provider call. */
export const useBanks = (country: string) =>
  useQuery({
    queryKey: ["banking", "banks", country],
    queryFn: async () =>
      unwrap(
        await api.GET("/banking/banks", { params: { query: { country } } }),
      ),
    enabled: country.length === 2,
  });

/**
 * Whether an Enable Banking application id is stored. Without one, connecting cannot work,
 * and a dead button that fails on click is worse than no button.
 *
 * Reuses `useSettingsSchema` (key `["settings-schema"]`) rather than issuing its own query
 * on `/settings/schema`: the settings mutations already invalidate that key, so saving an
 * application id in the Integrations tab refreshes this tab too.
 */
export function useEnableBankingConfigured() {
  const query = useSettingsSchema();
  const configured = (query.data ?? []).some(
    (s) => s.key === "enable_banking.app_id" && s.is_set,
  );
  return { configured, isPending: query.isPending };
}

/**
 * Refreshes every query after a delete or a rename, except the deletion counts (account or
 * connection): the dialog that asked for them is still mounted, and refetching the counts of
 * an account that no longer exists would 404 and flash "Couldn't check" just before the
 * dialog closes.
 */
export function invalidateEverything(qc: QueryClient) {
  return qc.invalidateQueries({
    predicate: (q) => !q.queryKey.includes("deletion"),
  });
}

export function useAccountMutations() {
  const qc = useQueryClient();
  const invalidateAll = () => invalidateEverything(qc);
  const { t } = useTranslation();
  const toast = useToast();
  const refresh = () => void qc.invalidateQueries({ queryKey: ["accounts"] });
  const saved = () => {
    toast.push({ kind: "success", message: t("common.saved") });
    refresh();
  };
  // Every mutation below is a household member acting on their own money: a failure that
  // goes unsaid reads as success, and for the manual balance save in particular, as the
  // household's net worth silently having changed.
  const onError = (err: unknown) =>
    toast.push({ kind: "error", message: errorMessage(err, t) });
  return {
    createManual: useMutation({
      mutationFn: async (body: ManualAccountIn) =>
        unwrap(await api.POST("/accounts", { body })),
      // The plan's settings list accounts too: the new one can take a role straight away.
      // A crypto wallet's own toast (the Accounts tab's) says it was added and where its coins
      // go: "Saved" beside it would be a second announcement.
      onSuccess: (account) => {
        if (isWallet(account)) refresh();
        else saved();
        void qc.invalidateQueries({ queryKey: ["plan"] });
      },
      onError,
    }),
    update: useMutation({
      mutationFn: async ({ id, patch }: { id: string; patch: AccountPatch }) =>
        unwrap(
          await api.PATCH("/accounts/{account_id}", {
            params: { path: { account_id: id } },
            body: patch,
          }),
        ),
      onSuccess: (_data, { patch }) => {
        saved();
        // A name shows on every page (Expenses' entries, filter and transfer labels, Home, the
        // plan and its checklist, notifications), so a rename refreshes them all.
        if (patch.display_name != null) void invalidateAll();
        // Showing or hiding an account changes every Expenses list and total, and the
        // plan's close card, which counts what is left to categorise.
        if (patch.in_expenses != null) {
          void qc.invalidateQueries({ queryKey: ["expenses"] });
          void qc.invalidateQueries({ queryKey: ["plan"] });
        }
      },
      onError,
    }),
    setBalance: useMutation({
      mutationFn: async ({ id, amount }: { id: string; amount: string }) =>
        unwrap(
          await api.PUT("/accounts/{account_id}/balance", {
            params: { path: { account_id: id } },
            body: { amount },
          }),
        ),
      onSuccess: saved,
      onError,
    }),
    archive: useMutation({
      mutationFn: async ({ id }: { id: string; name: string }) => {
        // 204: the client middleware throws on errors, so there is no body to unwrap.
        await api.POST("/accounts/{account_id}/archive", {
          params: { path: { account_id: id } },
        });
      },
      onSuccess: (_data, { name }) => {
        toast.push({
          kind: "success",
          message: t("accounts.archived", { name }),
        });
        refresh();
        void qc.invalidateQueries({ queryKey: ["accounts", "archived"] });
        // The Investments page lists the accounts its lines are in, and trades into open ones.
        void qc.invalidateQueries({ queryKey: investmentsKeys.overviews });
      },
      onError,
    }),
    // No onError toast: the delete dialog shows the failure in front of the person, and a
    // toast as well would be a second announcement of one error.
    deleteAccount: useMutation({
      mutationFn: async ({
        id,
        confirmName,
      }: {
        id: string;
        name: string;
        confirmName: string;
      }) => {
        await api.DELETE("/accounts/{account_id}", {
          params: {
            path: { account_id: id },
            query: { confirm_name: confirmName },
          },
        });
      },
      // Expenses, the Monthly plan, the dashboard and jobs all change when an account goes;
      // a stale Expenses month would read as the delete not having worked. Returning the
      // promise keeps the dialog's spinner until the screen is current.
      onSuccess: (_data, { name }) => {
        toast.push({
          kind: "success",
          message: t("accounts.delete.done", { name }),
        });
        return invalidateAll();
      },
    }),
    restore: useMutation({
      mutationFn: async (id: string) =>
        unwrap(
          await api.POST("/accounts/{account_id}/restore", {
            params: { path: { account_id: id } },
          }),
        ),
      onSuccess: () => {
        refresh();
        void qc.invalidateQueries({ queryKey: ["accounts", "archived"] });
        // The Investments page lists the accounts its lines are in, and trades into open ones.
        void qc.invalidateQueries({ queryKey: investmentsKeys.overviews });
      },
      onError,
    }),
    // Queues one sync per bank account that can sync now. No start toast: each row carries
    // its own state from here and one toast sums the batch up once every run has finished
    // (see useSyncTracking).
    syncAll: useMutation({
      mutationFn: async () => unwrap(await api.POST("/accounts/sync")),
      onSuccess: refresh,
      onError,
    }),
    // One account, from the Sync on a row whose sync failed. A refusal (its bank's consent
    // ended, or the bank is limiting it) says why in a toast and re-reads the accounts, so the
    // row moves to the state that holds the fix (Reconnect on the bank's card, or Rate-limited).
    syncOne: useMutation({
      mutationFn: async (id: string) =>
        unwrap(
          await api.POST("/accounts/{account_id}/sync", {
            params: { path: { account_id: id } },
          }),
        ),
      onSuccess: refresh,
      onError: (err: unknown) => {
        refresh();
        onError(err);
      },
    }),
  };
}

/** The browser is sent to the bank's page next: only ever an https one. */
function httpsOnly<T extends { url: string }>(result: T): T {
  if (!isHttpsUrl(result.url)) throw new UnsafeUrlError();
  return result;
}

export function useConnectionMutations() {
  const qc = useQueryClient();
  const invalidateAll = () => invalidateEverything(qc);
  const { t } = useTranslation();
  const toast = useToast();
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["banking", "connections"] });
    void qc.invalidateQueries({ queryKey: ["accounts"] });
  };
  const onError = (err: unknown) =>
    toast.push({ kind: "error", message: errorMessage(err, t) });
  return {
    authorize: useMutation({
      mutationFn: async (body: AuthorizationIn) =>
        httpsOnly(unwrap(await api.POST("/banking/authorizations", { body }))),
      onError,
    }),
    reconnect: useMutation({
      mutationFn: async (id: string) =>
        httpsOnly(
          unwrap(
            await api.POST("/banking/connections/{connection_id}/reconnect", {
              params: { path: { connection_id: id } },
            }),
          ),
        ),
      // The recovery action for an expired consent must never fail silently: a household
      // that clicks Reconnect and sees nothing has no way to know whether to click again.
      // The two Enable Banking configuration refusals are the exception: the card that asked
      // shows them as an alert with the fix, and a toast as well would say it twice.
      onError: (err) => {
        if (isRedirectNotAllowed(err) || isProviderMisconfigured(err)) return;
        onError(err);
      },
    }),
    // No onError toast: the disconnect dialog shows the failure itself.
    disconnect: useMutation({
      mutationFn: async ({
        id,
        deleteAccounts,
        confirmName,
      }: {
        id: string;
        bank: string;
        /** What the person chose: drives the toast, and which queries to refresh. */
        kind: "keep" | "delete" | "deleteOnly";
        count: number;
        deleteAccounts: boolean;
        confirmName?: string;
      }) => {
        await api.DELETE("/banking/connections/{connection_id}", {
          params: {
            path: { connection_id: id },
            // Keeping the accounts is the server's default: send no flag at all.
            query: deleteAccounts
              ? { delete_accounts: true, confirm_name: confirmName }
              : undefined,
          },
        });
      },
      onSuccess: (_data, { kind, bank, count }) => {
        if (kind === "keep") {
          toast.push({
            kind: "success",
            message: t("accounts.disconnect.doneKeep", { bank }),
          });
          refresh();
          return;
        }
        toast.push({
          kind: "success",
          message: t(
            kind === "delete"
              ? "accounts.disconnect.doneDelete"
              : "accounts.disconnect.doneDeleteOnly",
            { bank, count },
          ),
        });
        return invalidateAll();
      },
    }),
  };
}
