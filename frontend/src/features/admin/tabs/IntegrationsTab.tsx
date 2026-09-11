import { IntegrationsForm } from "@/features/settings/IntegrationsForm";
import {
  useProbe,
  useSetSetting,
  useSettingsSchema,
  useUnsetSetting,
} from "@/features/settings/useSettings";

const GROUPS = ["enable_banking", "pricing"];

export function IntegrationsTab() {
  const schema = useSettingsSchema();
  const setSetting = useSetSetting();
  const unsetSetting = useUnsetSetting();
  const probe = useProbe();

  return (
    <IntegrationsForm
      items={schema.data ?? []}
      groups={GROUPS}
      onSave={(key, value) => setSetting.mutateAsync({ key, value })}
      onClear={(key) => unsetSetting.mutateAsync(key)}
      onProbe={(group) => probe.mutateAsync(group)}
    />
  );
}
