import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Button } from "@/shared/ui/Button";
import { useToast } from "@/shared/ui/Toast";
import { api, unwrap } from "@/shared/api/client";

const PATH = "/api/v1/banking/callback";

/**
 * The concrete callback URL for this finpanel install, shown inline in step 4 of the
 * Enable Banking guide so it can be pasted straight into "Allowed redirect URLs".
 *
 * The value comes from the server, which builds it from FINPANEL_PUBLIC_URL — the same
 * string it sends the provider. Deriving it from the browser's origin looks identical in
 * development and is wrong behind a reverse proxy, where it would have the operator register
 * a URL this instance never sends and every connection attempt would fail on a mismatch.
 * The origin is kept only as the placeholder shown while the query is in flight.
 */
export function CallbackUrl() {
  const { t } = useTranslation();
  const toast = useToast();
  const { data } = useQuery({
    queryKey: ["banking", "callback-url"],
    queryFn: async () => unwrap(await api.GET("/banking/callback-url")),
  });
  const url = data?.url ?? `${window.location.origin}${PATH}`;

  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      toast.push({ kind: "success", message: t("settings.eb.callbackCopied") });
    } catch {
      /* clipboard unavailable; the URL remains visible to copy by hand */
    }
  }

  return (
    <div className="flex items-center gap-2">
      <code className="rounded bg-surface-muted px-2 py-1 text-xs">{url}</code>
      <Button type="button" variant="secondary" onClick={() => void copy()}>
        {t("settings.eb.copy")}
      </Button>
    </div>
  );
}
