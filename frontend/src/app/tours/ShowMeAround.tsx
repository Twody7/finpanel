import { useCallback, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { useRouter } from "@tanstack/react-router";
import { Compass } from "lucide-react";
import { Button } from "@/shared/ui/Button";
import { TOURS, tourForPath } from "./registry";
import { useTour } from "./TourContext";

type History = {
  location: { pathname: string };
  subscribe: (cb: () => void) => () => void;
};

/** The address bar's path, kept live; read from `window.location` outside a router (a page
 *  test rendering a page on its own). */
function usePathname(): string {
  const router = useRouter({ warn: false }) as { history: History } | null;
  const subscribe = useCallback(
    (cb: () => void) => (router ? router.history.subscribe(cb) : () => {}),
    [router],
  );
  return useSyncExternalStore(
    subscribe,
    () => router?.history.location.pathname ?? window.location.pathname,
  );
}

/**
 * Replays the tour of what is in view (UX spec §4): the last action of a page's header. On
 * `/` it replays the Dashboard tour; on Admin → Accounts the Accounts tour. Absent where the
 * path has no tour, and hidden while a tour runs (kept in the page, so the focus can come
 * back to it when the tour ends). Below 640px it squares to its icon, keeping its name.
 */
export function ShowMeAround() {
  const { t } = useTranslation();
  const { running, start } = useTour();
  const raw = usePathname();
  const pathname = raw.length > 1 ? raw.replace(/\/+$/, "") : raw;
  const id = tourForPath(pathname, { replay: true });
  if (!id || !TOURS.has(id)) return null;
  const label = t("tours.common.showMeAround");
  return (
    <span hidden={!!running} className={running ? "hidden" : "contents"}>
      <Button
        variant="secondary"
        size="md"
        title={label}
        icon={<Compass aria-hidden="true" className="h-4 w-4 shrink-0" />}
        className="max-sm:w-10 max-sm:px-0"
        onClick={() => start(id, { replay: true })}
        data-tour-replay=""
      >
        <span className="max-sm:sr-only">{label}</span>
      </Button>
    </span>
  );
}
