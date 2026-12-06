import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/shared/ui/Button";
import { Card, SectionHeader } from "@/shared/ui/Card";
import { ImportWizard } from "./ImportWizard";

/**
 * A one-off step, not a list of past imports: the wizard writes a year's month totals and
 * that is all that stays. The card says what it does, then becomes the wizard.
 */
export function ImportTab() {
  const { t } = useTranslation();
  const [wizard, setWizard] = useState(false);
  const start = useRef<HTMLButtonElement>(null);
  const opened = useRef(false);
  // Closing the wizard hands focus back to the button that opened it.
  useEffect(() => {
    if (wizard) opened.current = true;
    else if (opened.current) start.current?.focus();
  }, [wizard]);
  return (
    <Card>
      {wizard ? (
        <ImportWizard onClose={() => setWizard(false)} />
      ) : (
        <div className="flex flex-col gap-4">
          <SectionHeader
            title={t("expenses.import.title")}
            description={t("expenses.import.intro")}
          />
          <div>
            <Button
              ref={start}
              data-tour="expenses.startImport"
              onClick={() => setWizard(true)}
            >
              {t("expenses.import.start")}
            </Button>
          </div>
        </div>
      )}
    </Card>
  );
}
