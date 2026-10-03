import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Plus } from "lucide-react";
import { Button } from "@/shared/ui/Button";
import { Card, SectionHeader } from "@/shared/ui/Card";
import { ImportsList } from "./ImportsList";
import { ImportWizard } from "./ImportWizard";

export function ImportTab() {
  const { t } = useTranslation();
  const [wizard, setWizard] = useState(false);
  return (
    <div className="flex flex-col gap-6">
      {/* The wizard is the task in hand, so it opens above the list rather than below it,
          where on a short screen it would appear out of view. */}
      {wizard && (
        <Card>
          <ImportWizard onClose={() => setWizard(false)} />
        </Card>
      )}
      <Card padded={false} className="flex flex-col pb-2">
        <SectionHeader
          title={t("expenses.import.imports")}
          className="px-4 pb-3 pt-4 sm:px-5 sm:pt-5"
          actions={
            !wizard && (
              <Button
                icon={<Plus aria-hidden="true" className="h-4 w-4" />}
                onClick={() => setWizard(true)}
              >
                {t("expenses.import.new")}
              </Button>
            )
          }
        />
        <ImportsList />
      </Card>
    </div>
  );
}
