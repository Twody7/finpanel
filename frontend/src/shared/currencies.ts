/**
 * Currencies offered by the household setup wizard's GeneralTab / HouseholdStep and (in a
 * later pass) the manual-account dialog. One source of truth so the two pickers can't drift
 * the first time someone adds a currency.
 */
export const CURRENCIES = [
  "EUR",
  "USD",
  "GBP",
  "CHF",
  "SEK",
  "NOK",
  "DKK",
  "PLN",
  "CZK",
  "BRL",
];

/** "EUR" is developer vocabulary; show the code with the name it means after it. */
export function currencyLabel(code: string, locale: string): string {
  try {
    const name = new Intl.DisplayNames([locale], { type: "currency" }).of(
      code,
    );
    return name ? `${code} — ${name}` : code;
  } catch {
    return code;
  }
}
