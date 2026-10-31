import { forwardRef, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useLocale } from "@/features/household/useLocale";
import { displayLocale } from "@/shared/format";
import { Alert } from "@/shared/ui/Alert";
import { RedirectUrl } from "../RedirectUrl";
import {
  DISCLOSURE,
  DISCLOSURE_BODY,
  DISCLOSURE_SUMMARY,
  DisclosureChevron,
} from "../SettingGuide";
import { ExternalGuideLink } from "@/shared/guide/ExternalGuideLink";
import { EbScreenshot } from "./EbScreenshot";
import { useEbCopy } from "./GuideStep";
import { ALL_SHOTS, DOCS_BASE, TROUBLESHOOT_SHOTS } from "./steps";
import type { EbGuideStatus } from "./useEbGuideStatus";

/** One question of a guide's "If something goes wrong", and its answer. */
export function Question({ q, children }: { q: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-2">
      <h4 className="font-medium text-text">{q}</h4>
      {children}
    </div>
  );
}

/** "If something goes wrong": collapsed under the steps; opened where an error points to it. */
export const Troubleshoot = forwardRef<
  HTMLDetailsElement,
  { status: EbGuideStatus; open: boolean; onToggle: (open: boolean) => void }
>(function Troubleshoot({ status, open, onToggle }, ref) {
  const ebt = useEbCopy(status.env);
  const step = (id: string) => status.numberOf(id);
  return (
    <details
      ref={ref}
      open={open}
      onToggle={(e) => onToggle(e.currentTarget.open)}
      className={DISCLOSURE}
    >
      <summary className={DISCLOSURE_SUMMARY}>
        <DisclosureChevron />
        {ebt("troubleshoot.title")}
      </summary>
      {open && (
        <div
          className={`${DISCLOSURE_BODY} flex flex-col gap-5 text-sm text-text`}
        >
          <Question q={ebt("troubleshoot.redirect.q")}>
            <p>{ebt("troubleshoot.redirect.a")}</p>
            <RedirectUrl />
            {TROUBLESHOOT_SHOTS.map((s) => (
              <EbScreenshot key={s.file} shot={s} />
            ))}
          </Question>
          <Question q={ebt("troubleshoot.auth.q")}>
            <p>
              {ebt("troubleshoot.auth.a", {
                startStep: step("start"),
                appIdStep: step("appId"),
              })}
            </p>
          </Question>
          <Question q={ebt("troubleshoot.noBank.q")}>
            <p>{ebt("troubleshoot.noBank.a")}</p>
          </Question>
          {/* Only real-bank applications link accounts. */}
          {status.env === "production" && (
            <Question q={ebt("troubleshoot.notLinked.q")}>
              <p>
                {ebt("troubleshoot.notLinked.a", { linkStep: step("link") })}
              </p>
            </Question>
          )}
        </div>
      )}
    </details>
  );
});

/** The docs link and the screenshots' date, under everything else. */
export function Colophon({ status }: { status: EbGuideStatus }) {
  const { i18n } = useTranslation();
  const ebt = useEbCopy(status.env);
  const locale = useLocale();
  // The newest capture: the footnote dates the screens as a whole.
  const newest = ALL_SHOTS.map((s) => s.capturedOn)
    .sort()
    .at(-1)!;
  const month = new Intl.DateTimeFormat(displayLocale(i18n.language, locale), {
    month: "long",
    year: "numeric",
  }).format(new Date(`${newest}-01T12:00:00`));
  return (
    <div className="flex flex-col gap-2 text-xs text-text-muted">
      <ExternalGuideLink href={`${DOCS_BASE}enable-banking.md`}>
        {ebt("onGithub")}
      </ExternalGuideLink>
      <p>{ebt("screensAsOf", { month })}</p>
    </div>
  );
}

/** After the last step: what now happens on its own, and the one thing to remember. */
export function Finished({ status }: { status: EbGuideStatus }) {
  const ebt = useEbCopy(status.env);
  return (
    <section className="flex flex-col gap-4 text-sm text-text">
      <Alert tone="success" title={ebt("finished.title")}>
        {ebt("finished.body")}
      </Alert>
      <p>{ebt("finished.addressChange")}</p>
      <RedirectUrl />
    </section>
  );
}
