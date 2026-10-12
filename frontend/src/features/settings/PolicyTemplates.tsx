import { useTranslation } from "react-i18next";
import { Copy } from "lucide-react";
import { Button } from "@/shared/ui/Button";
import { useToast } from "@/shared/ui/Toast";

const POLICIES_KEY = "settings.guide.enable_banking.policies";

/**
 * Starter texts for the privacy policy and terms links a Production Enable Banking
 * application asks for. finpanel has no public pages, so the person publishes these
 * somewhere public and pastes the links into the control panel's form.
 *
 * Its own container: the two texts sit side by side only when this block is wide enough
 * for two readable columns, whatever the page around it does.
 */
export function PolicyTemplates() {
  const { t } = useTranslation();

  return (
    <div className="flex flex-col gap-3 [container-type:inline-size]">
      <p className="text-xs text-text-muted">{t(`${POLICIES_KEY}.edit`)}</p>
      <div className="grid gap-4 [@container(min-width:40rem)]:grid-cols-2">
        <CopyableText
          label={t(`${POLICIES_KEY}.privacy.label`)}
          text={t(`${POLICIES_KEY}.privacy.text`)}
          copyLabel={t("settings.eb.copyPrivacyLabel")}
          copiedMessage={t("settings.eb.privacyCopied")}
        />
        <CopyableText
          label={t(`${POLICIES_KEY}.terms.label`)}
          text={t(`${POLICIES_KEY}.terms.text`)}
          copyLabel={t("settings.eb.copyTermsLabel")}
          copiedMessage={t("settings.eb.termsCopied")}
        />
      </div>
    </div>
  );
}

/** A labelled read-only text in a calm panel, with a Copy button under it. */
function CopyableText({
  label,
  text,
  copyLabel,
  copiedMessage,
}: {
  label: string;
  text: string;
  /** The button's accessible name; its visible label stays "Copy". */
  copyLabel: string;
  copiedMessage: string;
}) {
  const { t } = useTranslation();
  const toast = useToast();

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      toast.push({ kind: "success", message: copiedMessage });
    } catch {
      /* clipboard unavailable; the text remains visible to copy by hand */
    }
  }

  return (
    <div className="flex min-w-0 flex-col items-start gap-2">
      <p className="text-sm font-medium text-text">{label}</p>
      {/* Body-colour text: muted text on this fill falls short of AA. */}
      <p className="w-full rounded-md bg-surface-subtle p-3 text-sm text-text">
        {text}
      </p>
      <Button
        type="button"
        variant="secondary"
        size="sm"
        icon={<Copy aria-hidden="true" className="h-4 w-4" />}
        aria-label={copyLabel}
        onClick={() => void copy()}
      >
        {t("settings.eb.copy")}
      </Button>
    </div>
  );
}
