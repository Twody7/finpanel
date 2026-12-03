import { createContext, useContext } from "react";
import { useNavigate } from "@tanstack/react-router";

export type NavigateFn = (opts: {
  to: string;
  /** The route's path params ("/trackers/{-$tab}" takes `{ tab: id }`). */
  params?: Record<string, string>;
  search?:
    | Record<string, unknown>
    | ((prev: Record<string, unknown>) => Record<string, unknown>);
  /** Replace the current history entry, so Back doesn't return to it. */
  replace?: boolean;
  /** An element id on the page to scroll to ("children" for `/admin#children`). */
  hash?: string;
}) => void;

export const NavigateContext = createContext<NavigateFn | null>(null);

export function useNavigateFn(): NavigateFn {
  const override = useContext(NavigateContext);
  // eslint-disable-next-line react-hooks/rules-of-hooks
  return override ?? (useNavigate() as unknown as NavigateFn);
}
