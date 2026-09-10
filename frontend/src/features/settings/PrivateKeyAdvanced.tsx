import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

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
      className="rounded border border-text-muted/20 p-3"
    >
      <summary className="cursor-pointer text-sm font-medium">
        {t("settings.eb.advancedTitle")}
      </summary>
      {open && (
        <div className="mt-3 flex flex-col gap-2 text-sm">
          <p className="text-text-muted">{t("settings.eb.advancedIntro")}</p>
          {children}
          <p className="text-xs text-text-muted">
            {t("settings.eb.advancedReplaceHelp")}
          </p>
          <p className="text-xs text-text-muted">
            {t("settings.eb.advancedClearHelp")}
          </p>
        </div>
      )}
    </details>
  );
}
