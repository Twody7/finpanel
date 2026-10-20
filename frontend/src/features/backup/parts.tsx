import { Fragment, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useLocale } from "@/features/household/useLocale";
import { formatWhen } from "./time";

/** "yesterday" reads "Yesterday" where it opens a Stat value. */
export function Relative({ children }: { children: ReactNode }) {
  return (
    <span className="inline-block first-letter:uppercase">{children}</span>
  );
}

/**
 * A backup's file name, in monospace, that wraps only after a "-" or a "." (a <wbr> after each)
 * so a narrow column never splits "sql.enc". A part wider than the line still breaks, so
 * nothing scrolls sideways on a phone.
 */
export function FileName({ name }: { name: string }) {
  return (
    <span className="font-mono [overflow-wrap:anywhere]">
      {name.split(/(?<=[-.])/).map((part, i) => (
        <Fragment key={i}>
          {i > 0 && <wbr />}
          {part}
        </Fragment>
      ))}
    </span>
  );
}

/** "13/10/2026, 03:00 UTC · 04:00 on this device": never a bare time in an unnamed zone. */
export function When({ iso }: { iso: string }) {
  const { t } = useTranslation();
  const locale = useLocale();
  return (
    <span className="block">
      {t("backup.latest.when", formatWhen(iso, locale))}
    </span>
  );
}
