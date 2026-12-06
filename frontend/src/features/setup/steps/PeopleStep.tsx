import { useTranslation } from "react-i18next";
import { Button } from "@/shared/ui/Button";
import { People } from "@/features/household/People";
import { usePeople } from "@/features/household/usePeople";
import { WizardActions } from "../WizardActions";

type Props = {
  onDone: () => void;
  onSkip: () => void;
  /** `true` once someone else can sign in: the step is done, not skipped. */
  onFinishLater: (done: boolean) => void;
  onBack?: () => void;
};

/**
 * Who else signs in: the Household card's people list and dialogs. Each person is added on
 * the spot, so Continue saves nothing. Continue marks the step done even with nobody added (a
 * household of one has nobody to add); Skip the rest marks it done once someone else can sign
 * in, and Skip this step leaves it skipped.
 */
export function PeopleStep({ onDone, onSkip, onFinishLater, onBack }: Props) {
  const { t } = useTranslation();
  const people = usePeople();
  const others = (people.data ?? []).some((p) => !p.you);
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-1">
        <h2 className="text-lg font-semibold tracking-tight text-text">
          {t("setup.people.title")}
        </h2>
        <p className="text-sm text-text-muted">{t("setup.people.intro")}</p>
      </div>
      {/* The intro above says what the card's hint would. */}
      <People hint={false} />
      <WizardActions
        onBack={onBack}
        onSkip={others ? undefined : onSkip}
        onFinishLater={() => onFinishLater(others)}
        primary={
          <Button type="button" onClick={onDone}>
            {t("common.continueOnly")}
          </Button>
        }
      />
    </div>
  );
}
