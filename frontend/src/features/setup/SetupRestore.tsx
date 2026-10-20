import { useEffect, useId, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useNavigateFn } from "@/app/navigate";
import { RestoreForm } from "@/features/backup/restore/RestoreForm";
import { goRestarting } from "@/features/restart/search";

/**
 * Restore on a fresh install: the setup token stands in for a login, and travels only as the
 * `X-Setup-Token` header (RestoreForm keeps it in its own state, nowhere else). The key help is
 * the form's own disclosure under the key field.
 */
export function SetupRestore({ onBack }: { onBack: () => void }) {
  const { t } = useTranslation();
  const navigate = useNavigateFn();
  const headingId = useId();
  const heading = useRef<HTMLHeadingElement>(null);

  // Reached by choosing it: focus moves to the new screen's title.
  useEffect(() => heading.current?.focus(), []);

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-5">
      <div className="flex flex-col gap-1">
        <h2
          ref={heading}
          id={headingId}
          tabIndex={-1}
          className="text-lg font-semibold tracking-tight text-text"
        >
          {t("setup.restore.title")}
        </h2>
        <p className="max-w-prose text-sm text-text-muted">
          {t("setup.restore.intro")}
        </p>
      </div>
      <RestoreForm
        mode="setup"
        onLeave={onBack}
        onRestored={(landing) => goRestarting(navigate, landing)}
      />
    </section>
  );
}
