import { useTranslation } from "react-i18next";
import { Compass } from "lucide-react";
import { Button } from "@/shared/ui/Button";
import { useTour } from "./TourContext";

/**
 * The last action of a page's header, shown only while the page's own tour is held back: tours
 * are on, it hasn't been seen, and it didn't start on its own because another tour ended here
 * (the welcome left by a link onto Expenses). It replays that tour; the run marks it seen, so
 * it never comes back. Every other time the account menu's item below Welcome tour replays a
 * page's tour. Below 640px it squares to its icon, keeping its name.
 */
export function ShowMeAround() {
  const { t } = useTranslation();
  const { held, start } = useTour();
  if (!held) return null;
  const label = t("tours.common.showMeAround");
  return (
    <Button
      variant="secondary"
      size="md"
      title={label}
      icon={<Compass aria-hidden="true" className="h-4 w-4 shrink-0" />}
      className="max-sm:w-10 max-sm:px-0"
      onClick={() => start(held, { replay: true })}
    >
      <span className="max-sm:sr-only">{label}</span>
    </Button>
  );
}
