import { Fragment } from "react";
import { useTranslation } from "react-i18next";
import { Copy } from "lucide-react";
import { Alert } from "@/shared/ui/Alert";
import { Button } from "@/shared/ui/Button";
import { useToast } from "@/shared/ui/Toast";
import { useCallbackUrl } from "./useSettings";

/**
 * The concrete callback URL for this finpanel install, shown inline in step 3 of the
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
/**
 * The URL with a break opportunity after each path "/" (never inside "//"), so a narrow
 * screen wraps it between segments instead of mid-word. Display only: Copy uses the string.
 */
function withSlashBreaks(url: string) {
  return url.split(/(?<=\/)(?!\/)/).map((part, i) => (
    <Fragment key={i}>
      {i > 0 && <wbr />}
      {part}
    </Fragment>
  ));
}

export function CallbackUrl() {
  const { t } = useTranslation();
  const toast = useToast();
  const { data, isPending, isError } = useCallbackUrl();

  async function copy(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      toast.push({ kind: "success", message: t("settings.eb.callbackCopied") });
    } catch {
      /* clipboard unavailable; the URL remains visible to copy by hand */
    }
  }

  // The Copy button is the same in every state; only whether it works changes.
  const copyButton = (url?: string) => (
    <Button
      type="button"
      variant="secondary"
      size="sm"
      icon={<Copy aria-hidden="true" className="h-4 w-4" />}
      aria-label={t("settings.eb.copyCallbackLabel")}
      disabled={!url}
      onClick={url ? () => void copy(url) : undefined}
    >
      {t("settings.eb.copy")}
    </Button>
  );

  if (isPending) {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-text-muted">
          {t("settings.eb.callbackLoading")}
        </span>
        {copyButton()}
      </div>
    );
  }

  if (isError || !data) {
    return (
      <div className="flex flex-col items-start gap-2">
        <Alert tone="danger" role="alert" className="w-full max-w-xl">
          {t("settings.eb.callbackError")}
        </Alert>
        {copyButton()}
      </div>
    );
  }

  const url = data.url;

  return (
    // The exact string to paste: a calm panel, monospaced, with the copy action beside it.
    <div className="flex w-full max-w-xl flex-wrap items-center gap-2 rounded-md bg-surface-subtle py-1.5 pl-3 pr-1.5">
      <code className="min-w-0 flex-1 break-words font-mono text-xs text-text">
        {withSlashBreaks(url)}
      </code>
      {copyButton(url)}
    </div>
  );
}
