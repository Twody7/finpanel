import type { AnchorHTMLAttributes, MouseEvent, ReactNode } from "react";
import { useNavigateFn } from "./navigate";

/**
 * A real link (it has an href, so it opens in a new tab and announces as a link) that
 * navigates inside the app on a plain click instead of reloading the page. For components
 * that also render outside the router, where `<Link>` cannot be used.
 */
export function AppLink({
  to,
  search,
  hash,
  children,
  onClick: onClickProp,
  ...rest
}: Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href"> & {
  to: string;
  search?: Record<string, string>;
  /** An element id on the target page to land on. */
  hash?: string;
  children: ReactNode;
}) {
  const navigate = useNavigateFn();
  const query = search ? `?${new URLSearchParams(search).toString()}` : "";
  const onClick = (e: MouseEvent<HTMLAnchorElement>) => {
    // The caller's handler runs too (closing a drawer, say) - before, a passed onClick
    // replaced this one and the link reloaded the page instead of navigating in place.
    onClickProp?.(e);
    if (e.defaultPrevented || e.button !== 0) return;
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    navigate({
      to,
      ...(search ? { search: () => search } : {}),
      ...(hash ? { hash } : {}),
    });
  };
  return (
    <a
      href={`${to}${query}${hash ? `#${hash}` : ""}`}
      {...rest}
      onClick={onClick}
    >
      {children}
    </a>
  );
}
