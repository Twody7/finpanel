import { useEffect, useId, useRef } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/shared/ui/Button";

export type StartOption = "new" | "restore";

/**
 * A fresh install's first question: a new finpanel, or one brought back from a backup. It is
 * the wizard card's content, not a card of its own; the two options are divided by a rule.
 * `returnedFrom` is the option the person came back from, which takes focus.
 */
export function StartChoice({
  onChoose,
  returnedFrom,
}: {
  onChoose: (option: StartOption) => void;
  returnedFrom?: StartOption;
}) {
  const { t } = useTranslation();
  const headingId = useId();
  const newButton = useRef<HTMLButtonElement>(null);
  const restoreButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (returnedFrom === "new") newButton.current?.focus();
    else if (returnedFrom === "restore") restoreButton.current?.focus();
  }, [returnedFrom]);

  // Level with each other (mt-auto) at the bottom right of their option; full width on a phone.
  const action = "mt-auto w-full sm:w-auto sm:self-end";
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-6">
      <h2
        id={headingId}
        tabIndex={-1}
        className="text-lg font-semibold tracking-tight text-text"
      >
        {t("setup.start.title")}
      </h2>
      <div className="grid gap-6 sm:grid-cols-2">
        <div className="flex flex-col gap-3">
          <h3 className="text-base font-semibold text-text">
            {t("setup.start.newTitle")}
          </h3>
          <p className="text-sm text-text-muted">{t("setup.start.newBody")}</p>
          <Button
            ref={newButton}
            className={action}
            onClick={() => onChoose("new")}
          >
            {t("setup.start.new")}
          </Button>
        </div>
        <div className="flex flex-col gap-3 border-t border-border pt-6 sm:border-l sm:border-t-0 sm:pl-6 sm:pt-0">
          <h3 className="text-base font-semibold text-text">
            {t("setup.start.restoreTitle")}
          </h3>
          <p className="text-sm text-text-muted">
            {t("setup.start.restoreBody")}
          </p>
          <Button
            ref={restoreButton}
            variant="secondary"
            className={action}
            onClick={() => onChoose("restore")}
          >
            {t("setup.start.restore")}
          </Button>
        </div>
      </div>
    </section>
  );
}
