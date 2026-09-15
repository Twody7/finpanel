import { useEffect, useState } from "react";
import { useNavigate, useSearch } from "@tanstack/react-router";

/** How long the accounts query polls quickly after a successful return. */
export const BOOST_MS = 120000;

/**
 * Reads `?connected=` / `?banking_error=` once, then strips them.
 *
 * Stripping matters: without it a refresh or a Back press replays the success banner for
 * ever, long after the sync it is talking about has finished. The values are held in state
 * so the panel survives the replacing navigation that removes them.
 */
export function useReturnFromBank() {
  const search = useSearch({ strict: false }) as {
    connected?: string;
    banking_error?: string;
  };
  const navigate = useNavigate();
  const [connectedId, setConnectedId] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [boostUntil, setBoostUntil] = useState(0);

  useEffect(() => {
    if (!search.connected && !search.banking_error) return;
    if (search.connected) {
      setConnectedId(search.connected);
      // Accounts were discovered during the callback, but no balance has been fetched yet.
      setBoostUntil(Date.now() + BOOST_MS);
    }
    if (search.banking_error) setErrorCode(search.banking_error);
    void navigate({
      to: ".",
      search: (old: Record<string, unknown>) => ({
        ...old,
        connected: undefined,
        banking_error: undefined,
      }),
      replace: true,
    });
  }, [search.connected, search.banking_error, navigate]);

  return { connectedId, errorCode, boostUntil };
}
