import { useTranslation } from "react-i18next";
import { Button } from "@/shared/ui/Button";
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
    <div className="flex flex-col gap-4">
      <h2 className="text-lg font-semibold">{t("setup.integrations.title")}</h2>
      <IntegrationsForm
        items={schema.data ?? []}
        groups={GROUPS}
        onSave={(key, value) => setSetting.mutateAsync({ key, value })}
        onClear={(key) => unsetSetting.mutate(key)}
        onProbe={(group) => probe.mutateAsync(group)}
      />
      <div className="flex items-center gap-2">
        <Button type="button" onClick={onDone}>
          {t("common.continue")}
        </Button>
        <Button type="button" variant="ghost" onClick={onSkip}>
          {t("common.skip")}
        </Button>
        <Button type="button" variant="ghost" onClick={onFinishLater}>
          {t("common.finishLater")}
        </Button>
        {onBack && (
          <Button
            type="button"
            variant="ghost"
            onClick={onBack}
            className="ml-auto"
          >
            ← {t("common.back")}
          </Button>
        )}
      </div>
    </div>
  );
}
