import type { Account } from "./useAccounts";

type Named = Pick<
  Account,
  "kind" | "display_name" | "provider_name" | "product"
>;

/** The most characters an account's name holds (`AccountName` on the server). */
export const NAME_MAX = 120;

/** A name as the server stores it: trimmed, at most `NAME_MAX` characters. */
export function asName(text: string): string {
  return text.trim().slice(0, NAME_MAX).trim();
}

/**
 * The bank's own name for an account (`provider_name`, else `product`), whatever finpanel
 * calls it. Null for a manual or Kraken account (Kraken's card already says Kraken), and for
 * a bank account its bank gave no name.
 */
export function bankName(a: Named): string | null {
  if (a.kind !== "bank") return null;
  return a.provider_name || a.product || null;
}

/** True when the account goes by a name of the person's own, not the bank's. */
export function isRenamed(a: Named): boolean {
  const bank = bankName(a);
  return bank !== null && asName(bank) !== a.display_name.trim();
}
