import { useTranslation } from "react-i18next";
import { Button } from "@/shared/ui/Button";
import { useToast } from "@/shared/ui/Toast";

const PATH = "/api/v1/banking/callback";

/**
 * The concrete callback URL for this finpanel install, shown inline in step 4 of the
 * Enable Banking guide so it can be pasted straight into "Allowed redirect URLs".
 */
export function CallbackUrl() {
  const { t } = useTranslation();
  const toast = useToast();
  const url = `${window.location.origin}${PATH}`;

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
