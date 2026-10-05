import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  DISCLOSURE,
  DISCLOSURE_BODY,
  DISCLOSURE_SUMMARY,
  DisclosureChevron,
} from "./SettingGuide";

type Props = {
  children: ReactNode;
};

/**
 * Second, deeper collapsible inside the Enable Banking guide: bringing your own private
 * key. Kept out of the way of the "generate one for me" happy path, but still reachable
 * for anyone who exported a key from the Enable Banking control panel or manages their own.
 *
 * Controlled (rather than a bare <details>) so its contents - including the private key
 * SettingField - are not mounted into the DOM at all until this section is opened.
 */
export function PrivateKeyAdvanced({ children }: Props) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);

  return (
    <details
      open={open}
      onToggle={(e) => setOpen(e.currentTarget.open)}
      className={DISCLOSURE}
    >
      <summary className={DISCLOSURE_SUMMARY}>
        <DisclosureChevron />
        {t("settings.eb.advancedTitle")}
      </summary>
      {open && (
        <div className={`${DISCLOSURE_BODY} flex flex-col gap-3 text-sm`}>
          <p className="max-w-prose text-text-muted">
            {t("settings.eb.advancedIntro")}
          </p>
          {children}
          <ul className="flex max-w-prose flex-col gap-1 text-xs text-text-muted">
            <li>{t("settings.eb.advancedReplaceHelp")}</li>
            <li>{t("settings.eb.advancedClearHelp")}</li>
          </ul>
        </div>
      )}
    </details>
  );
}
