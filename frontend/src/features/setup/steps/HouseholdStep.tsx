import { useTranslation } from "react-i18next";
import { Button } from "@/shared/ui/Button";
import { HouseholdForm } from "@/features/household/HouseholdForm";

type Props = {
  onDone: () => void;
  onSkip: () => void;
  onFinishLater: () => void;
};

export function HouseholdStep({ onDone, onSkip, onFinishLater }: Props) {
  const { t } = useTranslation();

  return (
    <div className="flex flex-col gap-4">
      <h2 className="text-lg font-semibold">{t("setup.household.title")}</h2>
      <HouseholdForm
        submitLabel={t("common.continue")}
        onSaved={onDone}
        actions={
          <>
            <Button type="button" variant="ghost" onClick={onSkip}>
              {t("common.skip")}
            </Button>
            <Button type="button" variant="ghost" onClick={onFinishLater}>
              {t("common.finishLater")}
            </Button>
          </>
        }
      />
    </div>
  );
}
