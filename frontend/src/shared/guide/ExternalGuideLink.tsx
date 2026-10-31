import type { ReactNode } from "react";
import { ExternalLink } from "lucide-react";

/** An external link out to a provider's site, marked as leaving finpanel. */
export function ExternalGuideLink({
  href,
  children,
}: {
  href: string;
  children: ReactNode;
}) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer noopener"
      className="link inline-flex w-fit items-center gap-1"
    >
      {children}
      <ExternalLink aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
    </a>
  );
}
