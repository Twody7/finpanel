import { IntegrationsForm } from "@/features/settings/IntegrationsForm";
import {
  useProbe,
  useSetSetting,
  useSettingsSchema,
  useUnsetSetting,
} from "@/features/settings/useSettings";

// The cards render in this order: Enable Banking, Google Drive (both connect an outside
// service), Price providers, Web search.
const GROUPS = ["enable_banking", "gdrive", "pricing", "search"];

export function IntegrationsTab() {
  const schema = useSettingsSchema();
  const setSetting = useSetSetting();
  const unsetSetting = useUnsetSetting();
  const probe = useProbe();

  return (
    <IntegrationsForm
      items={schema.data ?? []}
      groups={GROUPS}
      // The governing grid-of-cards rule: every group (Enable Banking, Google Drive, Price
      // providers, Web search) is a full-width block, so each group's card spans both columns.
      cardLayout="grid"
      // A group's fields sit side by side (the two price providers; the search engine and
      // the Brave key) instead of queueing one under the other.
      fieldLayout="grid"
      onSave={(key, value) => setSetting.mutateAsync({ key, value })}
      onClear={(key) => unsetSetting.mutateAsync(key)}
      onProbe={(group) => probe.mutateAsync(group)}
    />
  );
}
