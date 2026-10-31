import { KrakenCard } from "@/features/kraken/KrakenCard";
import { IntegrationsForm } from "@/features/settings/IntegrationsForm";
import {
  useProbe,
  useSetSetting,
  useSettingsSchema,
  useUnsetSetting,
} from "@/features/settings/useSettings";

// The cards render in this order: Enable Banking, Kraken (the two where money comes from;
// Kraken has no settings group, so its card follows Enable Banking's), Google Drive, Price
// providers, Web search.
const GROUPS = ["enable_banking", "gdrive", "pricing", "search"];
const AFTER = { enable_banking: <KrakenCard /> };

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
      // providers, Web search) is a full-width block, so each group's card spans both columns,
      // and so does Kraken's.
      cardLayout="grid"
      // Only once the settings are read: shown earlier, the Kraken card would move down when
      // Enable Banking's card arrives above it, after a link had scrolled to it.
      insertAfter={schema.isPending ? undefined : AFTER}
      // A group's fields sit side by side (the two price providers; the search engine and
      // the Brave key) instead of queueing one under the other.
      fieldLayout="grid"
      onSave={(key, value) => setSetting.mutateAsync({ key, value })}
      onClear={(key) => unsetSetting.mutateAsync(key)}
      onProbe={(group) => probe.mutateAsync(group)}
    />
  );
}
