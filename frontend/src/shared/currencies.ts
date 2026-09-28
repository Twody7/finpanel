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

/**
 * "EUR" is developer vocabulary; show the code with the name it means after it.
 *
 * A currency's name is a word a translator would translate — vocabulary, not typography —
 * so `language` here must be the UI language (`i18n.language`), never the household's own
 * locale. Unlike a locale picker's endonyms, a currency has no self-name of its own: "US
 * Dollar" said in Portuguese is just Portuguese, not the dollar naming itself, so there is
 * nothing here for the household locale to honour.
 */
export function currencyLabel(code: string, language: string): string {
  try {
    const name = new Intl.DisplayNames([language], { type: "currency" }).of(
      code,
    );
    return name ? `${code} — ${name}` : code;
  } catch {
    return code;
  }
}
