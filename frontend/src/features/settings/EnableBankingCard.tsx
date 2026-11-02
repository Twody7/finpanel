import { useEffect, useId, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ArrowRight, BookOpen, CheckCircle2 } from "lucide-react";
import { AppLink } from "@/app/AppLink";
import { useGuide } from "@/app/guide";
import { useLocale } from "@/features/household/useLocale";
import { displayLocale } from "@/shared/format";
import { Badge } from "@/shared/ui/Badge";
import { Button } from "@/shared/ui/Button";
import { preloadEbGuide } from "./ebGuide/EbGuidePanel";
import { FINISHED } from "./ebGuide/steps";
import { useEbGuideStatus } from "./ebGuide/useEbGuideStatus";
import { SigningKeySection } from "./SigningKeySection";
import type { SettingView } from "./useSettings";

type Props = {
  /** The Application ID setting, used only to render the "Connected" badge. */
  appId: SettingView;
  /** The Application ID SettingField, rendered by the caller so it shares the group's draft state. */
  appIdField: ReactNode;
  /** The private key SettingField, rendered by the caller and placed in "Signing key". */
  privateKeyField: ReactNode;
  /**
   * The group's Save / Test connection / probe-result row, rendered by the caller (it owns
   * the draft, saving and probe state) and placed under the Application ID field instead of
   * below the whole card - so it sits directly under the field it acts on.
   */
  actions: ReactNode;
};

/**
 * The Enable Banking card: what it is and the way into the step-by-step guide (which opens in
 * the side panel) on the left; the Application ID field, its Connected badge, the next-step
 * link and the Save/Test row on the right; and, spanning both, the "Signing key" section.
 */
export function EnableBankingCard({
  appId,
  appIdField,
  privateKeyField,
  actions,
}: Props) {
  const { t } = useTranslation();
  const guide = useGuide();
  const progressId = useId();
  // The card is the guide's usual way in: fetch its code before the click.
  useEffect(() => preloadEbGuide(), []);
  // Docked, the open guide is right beside the card: the button says so and goes there.
  // As a sheet it covers the page, so the button is only seen while the guide is closed.
  const guideBeside =
    guide.open && guide.guideId === "enable-banking" && guide.docked;

  return (
    <div className="grid gap-x-8 gap-y-5 text-sm [@container(min-width:48rem)]:grid-cols-2">
      <div className="flex flex-col gap-3">
        <p className="max-w-prose text-text-muted">
          {t("settings.ebGuide.card.intro")}
        </p>
        <div className="flex flex-col items-start gap-1.5">
          <Button
            variant="secondary"
            // Where focus lands when the guide closes and whatever opened it is gone.
            data-guide-entry="enable-banking"
            aria-describedby={progressId}
            icon={<BookOpen aria-hidden="true" className="h-4 w-4" />}
            // Docked beside the card, the same button hides the guide again.
            aria-expanded={guideBeside}
            onClick={() =>
              guideBeside
                ? guide.closeGuide()
                : guide.openGuide("enable-banking")
            }
          >
            {t(
              guideBeside
                ? "settings.ebGuide.openActive"
                : "settings.ebGuide.open",
            )}
          </Button>
          <GuideProgress id={progressId} />
        </div>
      </div>
      <div className="flex flex-col gap-3">
        {appIdField}
        {appId.is_set && appId.value != null && (
          <>
            {/* w-fit, not items-start on the column: the column also stretches the App ID
                field above to max-w-xl, and items-start would collapse that too. */}
            <div className="w-fit max-w-full">
              <Badge
                tone="success"
                icon={
                  <CheckCircle2
                    aria-hidden="true"
                    className="h-3.5 w-3.5 text-success"
                  />
                }
              >
                {t("settings.eb.connected", { id: String(appId.value) })}
              </Badge>
            </div>
            {/* Without this, the operator finishes setup here with no signal that the next
                step - connecting an actual bank - lives in a different tab. */}
            <AppLink
              to="/admin/accounts"
              className="link inline-flex w-fit items-center gap-1"
            >
              {t("settings.eb.nextStep")}
              <ArrowRight aria-hidden="true" className="h-3.5 w-3.5" />
            </AppLink>
          </>
        )}
        {actions}
      </div>
      <SigningKeySection privateKeyField={privateKeyField} />
    </div>
  );
}

/** Under the guide's button: how long it takes, where the person is, or when they finished. */
function GuideProgress({ id }: { id: string }) {
  const { t, i18n } = useTranslation();
  const locale = useLocale();
  const status = useEbGuideStatus();
  const { finishedOn } = status.progress;

  let text: string;
  if (finishedOn) {
    const date = new Intl.DateTimeFormat(displayLocale(i18n.language, locale), {
      day: "numeric",
      month: "long",
      year: "numeric",
    }).format(new Date(`${finishedOn}T12:00:00`));
    text = t("settings.ebGuide.progress.done", { date });
  } else if (status.started) {
    const at =
      status.resume === FINISHED ? status.steps.at(-1)!.id : status.resume;
    text = t("settings.ebGuide.progress.inProgress", {
      n: status.numberOf(at),
      total: status.steps.length,
      title: t(`settings.ebGuide.steps.${at}.title`),
    });
  } else {
    text = t("settings.ebGuide.progress.notStarted");
  }
  return (
    <p id={id} className="text-xs text-text-muted">
      {text}
    </p>
  );
}
