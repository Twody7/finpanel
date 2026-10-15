import { useTranslation } from "react-i18next";
import { Alert } from "@/shared/ui/Alert";
import { CopyValue } from "@/shared/ui/CopyValue";
import { Skeleton } from "@/shared/ui/Skeleton";
import { useRedirectUrl } from "./useSettings";

/**
 * This finpanel's Enable Banking redirect URL, to paste into "Allowed redirect URLs".
 *
 * The value comes from the server, which builds it from FINPANEL_PUBLIC_URL: the same string
 * it sends Enable Banking. Deriving it from the browser's origin looks identical in
 * development and is wrong behind a reverse proxy, where the person would register a URL
 * this instance never sends and every connection would fail on a mismatch. So nothing is
 * guessed: a skeleton line while the request runs, an alert if it fails, and only the
 * server's answer is ever offered to copy.
 */
export function RedirectUrl() {
  const { t } = useTranslation();
  const { data, isPending, isError } = useRedirectUrl();

  if (isPending) {
    return (
      <div role="status" className="w-full max-w-xl">
        <span className="sr-only">{t("settings.eb.redirectLoading")}</span>
        <Skeleton className="h-10" />
      </div>
    );
  }
  if (isError || !data) {
    return (
      <Alert tone="danger" role="alert" className="w-full max-w-xl">
        {t("settings.eb.redirectError")}
      </Alert>
    );
  }
  return (
    <div className="w-full max-w-xl">
      <CopyValue
        value={data.url}
        copyLabel={t("settings.eb.copyLabel.redirect")}
      />
    </div>
  );
}
