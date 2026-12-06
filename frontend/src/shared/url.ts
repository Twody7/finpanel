/**
 * Whether a URL a provider sent (an Enable Banking authorisation page, Google's device page)
 * is one finpanel sends the browser to or links: an absolute https URL, nothing else. The
 * server checks the same; this is the second layer, should a CSP ever loosen.
 */
export function isHttpsUrl(value: unknown): value is string {
  if (typeof value !== "string" || !value) return false;
  try {
    // No base: a relative or protocol-relative address throws.
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
}

/** An Error for a provider URL that isn't https: shown as the generic failure. */
export class UnsafeUrlError extends Error {
  constructor() {
    super("The provider sent an address that isn't https");
    this.name = "UnsafeUrlError";
  }
}
