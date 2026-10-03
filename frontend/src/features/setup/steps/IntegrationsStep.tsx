import { useTranslation } from "react-i18next";
import { Button } from "@/shared/ui/Button";
import { WizardActions } from "../WizardActions";
import { IntegrationsForm } from "@/features/settings/IntegrationsForm";
import {
  useProbe,
  useSetSetting,
  useSettingsSchema,
  useUnsetSetting,
} from "@/features/settings/useSettings";

const GROUPS = ["enable_banking", "pricing"];

type Props = {
  onDone: () => void;
  onSkip: () => void;
  onFinishLater: () => void;
  /** Absent on the first editable step (the account step before it cannot be redone). */
  onBack?: () => void;
};

export function IntegrationsStep({
  onDone,
  onSkip,
  onFinishLater,
  onBack,
}: Props) {
  const { t } = useTranslation();
  const schema = useSettingsSchema();
  const setSetting = useSetSetting();
  const unsetSetting = useUnsetSetting();
  const probe = useProbe();

  return (
    <div className="flex flex-col gap-5">
      <h2 className="text-lg font-semibold tracking-tight text-text">
        {t("setup.integrations.title")}
      </h2>
      <IntegrationsForm
        items={schema.data ?? []}
        groups={GROUPS}
        onSave={(key, value) => setSetting.mutateAsync({ key, value })}
        onClear={(key) => unsetSetting.mutateAsync(key)}
        onProbe={(group) => probe.mutateAsync(group)}
      />
      <WizardActions
        onBack={onBack}
        onSkip={onSkip}
        onFinishLater={onFinishLater}
        primary={
          <Button type="button" onClick={onDone}>
            {t("common.continueOnly")}
          </Button>
        }
      />
    </div>
  );
}
