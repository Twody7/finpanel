import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Button } from "@/shared/ui/Button";
import { useToast } from "@/shared/ui/Toast";
import { api, unwrap } from "@/shared/api/client";

/**
 * The concrete callback URL for this finpanel install, shown inline in step 4 of the
 * Enable Banking guide so it can be pasted straight into "Allowed redirect URLs".
 *
 * The value comes from the server, which builds it from FINPANEL_PUBLIC_URL — the same
 * string it sends the provider. Deriving it from the browser's origin looks identical in
 * development and is wrong behind a reverse proxy, where it would have the operator register
 * a URL this instance never sends and every connection attempt would fail on a mismatch. So
 * that guess is never shown here: while the query is in flight this renders a muted
 * placeholder line with the Copy button disabled, on failure it renders an alert with the
 * Copy button disabled, and only once the server has actually answered does the real URL
 * appear as copyable text with an enabled Copy button.
 */
export function CallbackUrl() {
  const { t } = useTranslation();
  const toast = useToast();
  const { data, isPending, isError } = useQuery({
    queryKey: ["banking", "callback-url"],
    queryFn: async () => unwrap(await api.GET("/banking/callback-url")),
  });

  async function copy(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      toast.push({ kind: "success", message: t("settings.eb.callbackCopied") });
    } catch {
      /* clipboard unavailable; the URL remains visible to copy by hand */
    }
  }

  if (isPending) {
    return (
      <div className="flex items-center gap-2">
        <span className="text-xs text-text-muted">
          {t("settings.eb.callbackLoading")}
        </span>
        <Button type="button" variant="secondary" disabled>
          {t("settings.eb.copy")}
        </Button>
      </div>
    );
  }

  if (isError || !data) {
    return (
      <div className="flex items-center gap-2">
        <p role="alert" className="text-sm text-negative">
          {t("settings.eb.callbackError")}
        </p>
        <Button type="button" variant="secondary" disabled>
          {t("settings.eb.copy")}
        </Button>
      </div>
    );
  }

  const url = data.url;

  return (
    <div className="flex items-center gap-2">
      <code className="rounded bg-surface-muted px-2 py-1 text-xs">{url}</code>
      <Button type="button" variant="secondary" onClick={() => void copy(url)}>
        {t("settings.eb.copy")}
      </Button>
    </div>
  );
}
