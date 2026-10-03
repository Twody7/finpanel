import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/shared/ui/Button";
import { ImportsList } from "./ImportsList";
import { ImportWizard } from "./ImportWizard";

export function ImportTab() {
  const { t } = useTranslation();
  const [wizard, setWizard] = useState(false);
  return (
    <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-2">
      <div className="rounded-lg bg-surface-muted p-4 xl:col-span-2">
        <div className="mb-3 flex items-center justify-between gap-3">
          <h2 className="text-base font-semibold">
            {t("expenses.import.imports")}
          </h2>
          {!wizard && (
            <Button onClick={() => setWizard(true)}>
              {t("expenses.import.new")}
            </Button>
          )}
        </div>
        <ImportsList />
      </div>
      {wizard && (
        <div className="rounded-lg bg-surface-muted p-4 xl:col-span-2">
          <ImportWizard onClose={() => setWizard(false)} />
        </div>
      )}
    </div>
  );
}
