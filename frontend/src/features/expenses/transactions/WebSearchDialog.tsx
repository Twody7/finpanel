import { useEffect, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { ExternalLink } from "lucide-react";
import { AppLink } from "@/app/AppLink";
import { api, unwrap } from "@/shared/api/client";
import { isApiError } from "@/shared/api/errors";
import { errorMessage } from "@/shared/api/errorMessage";
import { Alert } from "@/shared/ui/Alert";
import { Button, buttonClass } from "@/shared/ui/Button";
import { Dialog } from "@/shared/ui/Dialog";
import { Skeleton } from "@/shared/ui/Skeleton";
import type { Txn } from "../api";
import { searchUrl, useWebSearch } from "./webSearch";
import { NewTab } from "./WebSearchControl";

/** The host a result links to, without a leading "www.". No favicon: fetching one would tell
 *  another site what was searched. */
const hostOf = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
};

const statusOf = (e: unknown) => (isApiError(e) ? e.status : 0);
// The server's problem type for a key Brave turned down: the fix is in Integrations.
const keyRefused = (e: unknown) =>
  isApiError(e) && e.type === "search-key-refused";
// A reopened entry shows what it found, spending no more of the household's Brave plan.
const RESULTS_KEPT_MS = 30 * 60_000;

/** Web results for one entry, fetched by finpanel's server from Brave. Mount it while open. */
export function WebSearchDialog({
  row,
  onClose,
}: {
  row: Txn;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const { engine, engineName } = useWebSearch();
  const results = useQuery({
    // Outside the "expenses" key, so a triage or rule change never makes it search again.
    queryKey: ["web-search", row.id, row.search_text],
    // Each call may count against the household's Brave plan: once per entry, kept.
    staleTime: Infinity,
    gcTime: RESULTS_KEPT_MS,
    retry: false,
    queryFn: async () =>
      unwrap(
        await api.GET("/transactions/{transaction_id}/web-search", {
          params: { path: { transaction_id: row.id } },
        }),
      ),
  });
  const status = results.isError ? statusOf(results.error) : null;
  // 409: the key was cleared since the settings loaded. Reload them, so the rows go back to
  // links that open the engine.
  useEffect(() => {
    if (status === 409)
      void qc.invalidateQueries({ queryKey: ["settings-schema"] });
  }, [status, qc]);

  const items = results.data?.results ?? [];
  const showing = results.isPending || items.length > 0;
  const retry = (
    <Button
      variant="secondary"
      size="sm"
      loading={results.isFetching}
      onClick={() => void results.refetch()}
    >
      {t("expenses.search.retry")}
    </Button>
  );

  let problem: ReactNode = null;
  if (results.isError) {
    const message = errorMessage(results.error, t);
    if (status === 409)
      problem = (
        <Alert tone="info" role="status">
          {t("expenses.search.noKey")}
        </Alert>
      );
    else if (status === 422)
      problem = (
        <Alert tone="info" role="status">
          {message}
        </Alert>
      );
    else if (status === 429)
      problem = (
        <Alert tone="warning" role="alert" action={retry}>
          {t("expenses.search.tooMany", { engine: engineName })}
        </Alert>
      );
    else
      problem = (
        <Alert
          tone="danger"
          role="alert"
          action={
            // The fix for a refused key is in Integrations; anything else may pass on retry.
            keyRefused(results.error) ? (
              <AppLink to="/admin/integrations" className="link text-sm">
                {t("expenses.search.toIntegrations")}
              </AppLink>
            ) : (
              retry
            )
          }
        >
          {message}
        </Alert>
      );
  }

  return (
    <Dialog
      open
      size="md"
      onClose={onClose}
      title={t("expenses.search.title", { text: row.search_text })}
    >
      <div className="flex flex-col gap-4">
        {results.isPending && (
          <>
            <ul
              aria-hidden="true"
              className="flex flex-col divide-y divide-border"
            >
              {[0, 1, 2].map((i) => (
                <li key={i} className="flex flex-col gap-1.5 py-3 first:pt-0">
                  <Skeleton className="h-4 w-2/3" />
                  <Skeleton className="h-3 w-1/4" />
                  <Skeleton className="h-3 w-full" />
                  <Skeleton className="h-3 w-5/6" />
                </li>
              ))}
            </ul>
            <p role="status" className="sr-only">
              {t("expenses.search.loading")}
            </p>
          </>
        )}
        {results.isSuccess && items.length === 0 && (
          <p className="text-sm text-text-muted">{t("expenses.search.none")}</p>
        )}
        {items.length > 0 && (
          <>
            <ul
              aria-label={t("expenses.search.resultsLabel")}
              className="flex flex-col divide-y divide-border"
            >
              {items.map((r, i) => (
                // Title and snippet are the search engine's text: React text only, never HTML.
                <li
                  key={`${i}-${r.url}`}
                  className="flex flex-col gap-1 py-3 first:pt-0"
                >
                  <a
                    href={r.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="link text-sm inline-flex w-fit items-start gap-1"
                  >
                    {r.title}
                    <ExternalLink
                      aria-hidden="true"
                      className="mt-0.5 h-3.5 w-3.5 shrink-0"
                    />
                    <NewTab />
                  </a>
                  <span className="truncate text-xs text-text-muted">
                    {hostOf(r.url)}
                  </span>
                  {r.snippet && (
                    <p className="line-clamp-3 text-sm text-text-muted">
                      {r.snippet}
                    </p>
                  )}
                </li>
              ))}
            </ul>
            <p role="status" className="sr-only">
              {t("expenses.search.found", { count: items.length })}
            </p>
          </>
        )}
        {problem}
        {status !== 409 && (
          <p className="text-xs text-text-muted">
            {t("expenses.search.privacy")}
          </p>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2">
          {/* The one way on when there is nothing to show: primary then, secondary beside
              results. It keeps its place either way. */}
          <a
            href={searchUrl(engine, row.search_text)}
            target="_blank"
            rel="noopener noreferrer"
            className={buttonClass(showing ? "secondary" : "primary")}
          >
            <ExternalLink aria-hidden="true" className="h-4 w-4" />
            {t("expenses.search.openIn", { engine: engineName })}
            <NewTab />
          </a>
          <Button variant="secondary" onClick={onClose}>
            {t("common.close")}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
