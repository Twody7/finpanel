import { useTranslation } from "react-i18next";
import { HouseholdForm } from "@/features/household/HouseholdForm";
import { WizardActions } from "../WizardActions";

type Props = {
  onDone: () => void;
  onSkip: () => void;
  onFinishLater: () => void;
  /** Never set in practice: the step before Household is the account, which cannot be redone. */
  onBack?: () => void;
};

export function HouseholdStep({
  onDone,
  onSkip,
  onFinishLater,
  onBack,
}: Props) {
  const { t } = useTranslation();

  return (
    <div className="flex flex-col gap-5">
      <h2 className="text-lg font-semibold tracking-tight text-text">
        {t("setup.household.title")}
      </h2>
      <HouseholdForm
        submitLabel={t("common.continue")}
        onSaved={onDone}
        renderActions={(submit) => (
          <WizardActions
            onBack={onBack}
            onSkip={onSkip}
            onFinishLater={onFinishLater}
            primary={submit}
          />
        )}
      />
    </div>
  );
}
