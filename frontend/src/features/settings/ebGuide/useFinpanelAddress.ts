import { useRedirectUrl } from "../useSettings";

/** The path the server appends to FINPANEL_PUBLIC_URL for Enable Banking's redirect. */
const REDIRECT_PATH = "/api/v1/banking/callback";

/** FINPANEL_PUBLIC_URL, read back from the redirect URL the server builds from it. */
export function publicBase(redirectUrl: string): string | null {
  return redirectUrl.endsWith(REDIRECT_PATH)
    ? redirectUrl.slice(0, -REDIRECT_PATH.length)
    : null;
}

/**
 * This finpanel's public addresses: the redirect URL Enable Banking must allow, and the
 * privacy and terms pages it links to. All are built from the configured public URL (the one
 * the server sends Enable Banking), never from the browser's address, which differs behind a
 * reverse proxy. Nothing is guessed while the server hasn't answered.
 */
export function useFinpanelAddress() {
  const query = useRedirectUrl();
  const redirect = query.data?.url ?? null;
  const base = redirect ? publicBase(redirect) : null;
  return {
    isPending: query.isPending,
    isError: query.isError,
    redirect,
    base,
    privacy: base ? `${base}/legal/privacy` : null,
    terms: base ? `${base}/legal/terms` : null,
  };
}
