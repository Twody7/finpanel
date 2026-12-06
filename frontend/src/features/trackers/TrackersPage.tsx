import { useEffect } from "react";
import { Link, useNavigate, useParams } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { Layers } from "lucide-react";
import { useDocumentTitle } from "@/app/useDocumentTitle";
import { errorMessage } from "@/shared/api/errorMessage";
import { Alert } from "@/shared/ui/Alert";
import { buttonClass } from "@/shared/ui/Button";
import { Delayed } from "@/shared/ui/Delayed";
import { EmptyState } from "@/shared/ui/EmptyState";
import { PAGE, PageHeader } from "@/shared/ui/PageHeader";
import { ShowMeAround } from "@/app/tours/ShowMeAround";
import "./tour";
import { Skeleton } from "@/shared/ui/Skeleton";
import {
  readLastTracker,
  trackerHref,
  useTrackers,
  writeLastTracker,
} from "./api";
import { TrackerPage } from "./TrackerPage";

/**
 * The Trackers route (UX §2.7): a tracker's page by its id. No id, or an unknown one, opens
 * the tracker last looked at (else the first); an archived one says so and how to restore
 * it; with no active tracker the page says how to add one.
 */
export function TrackersPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { tab } = useParams({ strict: false }) as { tab?: string };
  const trackers = useTrackers(true);
  const all = trackers.data;
  const found = all?.find((tr) => tr.id === tab);
  const href = all && !found ? trackerHref(all, readLastTracker()) : null;
  const target = href?.slice("/trackers/".length);
  useEffect(() => {
    if (target)
      void navigate({
        to: "/trackers/{-$tab}",
        params: { tab: target },
        replace: true,
      });
  }, [target, navigate]);
  const active = found && !found.archived_at ? found : undefined;
  useEffect(() => {
    if (active) writeLastTracker(active.id);
  }, [active]);
  useDocumentTitle(
    found
      ? found.archived_at
        ? t("trackers.docTitle", { name: found.name })
        : undefined // the tracker's page sets it
      : all && !target
        ? t("trackers.title")
        : undefined,
  );

  if (active) return <TrackerPage key={active.id} tracker={active} />;
  if (found)
    return (
      <div className={PAGE}>
        <PageHeader title={found.name} actions={<ShowMeAround />} />
        <EmptyState
          icon={<Layers />}
          title={t("trackers.archivedPage.title", { name: found.name })}
          body={t("trackers.archivedPage.body")}
          action={
            <Link
              to="/admin/{-$tab}"
              params={{ tab: "trackers" }}
              search={{ tracker: found.id }}
              className={buttonClass("secondary")}
            >
              {t("trackers.archivedPage.action")}
            </Link>
          }
        />
      </div>
    );
  if (trackers.isError)
    return (
      <div className={PAGE}>
        <PageHeader title={t("trackers.title")} actions={<ShowMeAround />} />
        <Alert tone="danger" role="alert">
          {errorMessage(trackers.error, t)}
        </Alert>
      </div>
    );
  if (all && !target)
    return (
      <div className={PAGE}>
        <PageHeader title={t("trackers.title")} actions={<ShowMeAround />} />
        <EmptyState
          icon={<Layers />}
          title={t("trackers.none.title")}
          body={t("trackers.none.body")}
          action={
            <Link
              to="/admin/{-$tab}"
              params={{ tab: "trackers" }}
              className={buttonClass("primary")}
            >
              {t("trackers.none.action")}
            </Link>
          }
        />
      </div>
    );
  // Loading, or on the way to the tracker it opens.
  return (
    <Delayed>
      <div role="status" aria-busy="true" className={PAGE}>
        <Skeleton className="h-8 w-48" />
        <Skeleton className="h-72 rounded-lg" />
        <Skeleton className="h-64 rounded-lg" />
      </div>
    </Delayed>
  );
}
