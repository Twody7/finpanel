import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { useToast } from "@/shared/ui/Toast";
import type { Account } from "@/features/accounts/useAccounts";
import { isExchange } from "./kraken";

/**
 * The Kraken card's links, handled once the accounts have loaded, then left out of the URL
 * (`replace`), as a bank return's params are:
 *
 * - `?replaceKey=<id>` (a refused key's notice, Investments' header and toast, the Accounts
 *   tab's alert): that line's form, Replace key (Connect again once disconnected). An id that
 *   isn't an active Kraken account (archived, deleted, mistyped) opens nothing and says so.
 * - `?kraken=connect` (the empty Investments page): the form for a new key.
 *
 * The card brings the form it opens to the middle of the screen; a link that opens nothing
 * brings the card itself into view (`card`).
 */
export function useKrakenLink(
  accounts: Account[] | undefined,
  card: () => HTMLElement | null,
  open: {
    replace: (account: Account) => void;
    connect: () => void;
  },
) {
  const { t } = useTranslation();
  const toast = useToast();
  const search = useSearch({ strict: false }) as Record<string, unknown>;
  const navigate = useNavigate();
  const handled = useRef<string | null>(null);
  const replaceKey =
    typeof search.replaceKey === "string" ? search.replaceKey : undefined;
  const connect = search.kraken === "connect";
  const asked = replaceKey
    ? `replace:${replaceKey}`
    : connect
      ? "connect"
      : null;
  // Read through a ref: the caller's handlers are written inline, their identity says nothing.
  const openRef = useRef(open);
  openRef.current = open;

  useEffect(() => {
    if (!asked) {
      handled.current = null;
      return;
    }
    if (!accounts || handled.current === asked) return;
    handled.current = asked;
    if (replaceKey) {
      const target = accounts.find(
        (a) => a.id === replaceKey && !a.archived_at && isExchange(a),
      );
      if (target) openRef.current.replace(target);
      else {
        // Nothing opens: the card is where the person can see why.
        card()?.scrollIntoView?.({ block: "start" });
        toast.push({
          kind: "info",
          message: t("accounts.kraken.card.linkMissing"),
        });
      }
    } else openRef.current.connect();
    void navigate({
      to: ".",
      search: (old: Record<string, unknown>) => ({
        ...old,
        replaceKey: undefined,
        kraken: undefined,
      }),
      replace: true,
    });
    // `card` is a lookup written inline by the caller: its identity says nothing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asked, accounts, replaceKey, toast, t, navigate]);
}
