import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { api, unwrap } from "@/shared/api/client";
import type { components } from "@/shared/api/schema";
import { useToast } from "@/shared/ui/Toast";
import { investmentsKeys } from "@/features/investments/api";
import { invalidateEverything, type Account } from "./useAccounts";

export type KrakenConnected = components["schemas"]["KrakenConnectOut"];
export type JobRun = components["schemas"]["JobRunOut"];

/** A key's two parts, as pasted. */
export type KrakenKey = { key: string; secret: string };

/** An account synced from an exchange (Kraken): its units and cash come from there only. */
export const isExchange = (a: Pick<Account, "kind">) => a.kind === "exchange";

/**
 * The name a new Kraken account takes: "Kraken", or "Kraken 2", "Kraken 3"... when an active
 * account already has it (compared without case). Renamed in its settings like any account.
 */
export function krakenName(accounts: Pick<Account, "display_name">[]): string {
  const taken = new Set(
    accounts.map((a) => a.display_name.trim().toLocaleLowerCase()),
  );
  const base = "Kraken";
  if (!taken.has(base.toLocaleLowerCase())) return base;
  for (let n = 2; ; n++) {
    const name = `${base} ${n}`;
    if (!taken.has(name.toLocaleLowerCase())) return name;
  }
}

/** What a pasted part keeps: a key never holds whitespace, a selection copy often adds it. */
export const pasted = (value: string) => value.replace(/\s+/g, "");

/** Whether the private key reads as base64, the check the server makes before sending it
 * (`base64.b64decode(..., validate=True)`): the alphabet, padding at the end only, and a
 * length in fours. No length is assumed beyond that. */
export const looksLikeSecret = (value: string) =>
  value.length > 0 &&
  value.length % 4 === 0 &&
  /^[A-Za-z0-9+/]+={0,2}$/.test(value);

/**
 * Connecting Kraken, replacing its key and disconnecting it. Each refreshes what the key
 * moves: the accounts, the investments overviews (its coins) and Home (its cash). Failures are
 * the dialogs' to say, in front of the person: no toast here.
 */
export function useKrakenMutations() {
  const qc = useQueryClient();
  const { t } = useTranslation();
  const toast = useToast();
  const refresh = () =>
    Promise.all([
      qc.invalidateQueries({ queryKey: ["accounts"] }),
      qc.invalidateQueries({ queryKey: investmentsKeys.overviews }),
      // The plan's settings list accounts: a new one can take a role at once.
      qc.invalidateQueries({ queryKey: ["plan"] }),
    ]);
  return {
    // `gcTime: 0` on both: a mutation keeps what it sent (the key and the private key) in the
    // app's cache, by default for five minutes after its dialog has gone. Never longer than
    // the dialog here.
    connect: useMutation({
      gcTime: 0,
      mutationFn: async (
        body: KrakenKey & { display_name: string; another: boolean },
      ) => unwrap(await api.POST("/investments/kraken", { body })),
      onSuccess: () => {
        toast.push({
          kind: "success",
          message: t("accounts.kraken.connected"),
        });
        void refresh();
      },
    }),
    replace: useMutation({
      gcTime: 0,
      mutationFn: async ({ id, ...body }: KrakenKey & { id: string }) =>
        unwrap(
          await api.PUT("/investments/kraken/{account_id}", {
            params: { path: { account_id: id } },
            body,
          }),
        ),
      onSuccess: () => {
        toast.push({ kind: "success", message: t("accounts.kraken.replaced") });
        void refresh();
      },
    }),
    disconnect: useMutation({
      mutationFn: async ({ id }: { id: string; name: string }) => {
        // 204: the client middleware throws on errors, so there is no body to unwrap.
        await api.DELETE("/investments/kraken/{account_id}", {
          params: { path: { account_id: id } },
        });
      },
      onSuccess: (_data, { name }) => {
        toast.push({
          kind: "success",
          message: t("accounts.kraken.disconnect.doneKeep", { name }),
        });
        return refresh();
      },
    }),
    // The account with its coins, their history, its cash and its key: the account's own
    // delete (`confirm_name` checked again by the server), which cascades to all of them.
    remove: useMutation({
      mutationFn: async ({
        id,
        confirmName,
      }: {
        id: string;
        name: string;
        confirmName: string;
        /** Already disconnected: the toast says only that it was deleted. */
        deleteOnly: boolean;
      }) => {
        await api.DELETE("/accounts/{account_id}", {
          params: {
            path: { account_id: id },
            query: { confirm_name: confirmName },
          },
        });
      },
      // Every page may show it (Home, Investments, the plan): refresh them all before the
      // dialog's spinner stops.
      onSuccess: (_data, { name, deleteOnly }) => {
        toast.push({
          kind: "success",
          message: t(
            deleteOnly
              ? "accounts.kraken.disconnect.doneDeleteOnly"
              : "accounts.kraken.disconnect.doneDelete",
            { name },
          ),
        });
        return invalidateEverything(qc);
      },
    }),
  };
}
