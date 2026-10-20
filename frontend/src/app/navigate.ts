import { createContext, useContext } from "react";
import { useNavigate } from "@tanstack/react-router";

export type NavigateFn = (opts: {
  to: string;
  search?:
    | Record<string, unknown>
    | ((prev: Record<string, unknown>) => Record<string, unknown>);
  /** Replace the current history entry, so Back doesn't return to it. */
  replace?: boolean;
}) => void;

export const NavigateContext = createContext<NavigateFn | null>(null);

export function useNavigateFn(): NavigateFn {
  const override = useContext(NavigateContext);
  // eslint-disable-next-line react-hooks/rules-of-hooks
  return override ?? (useNavigate() as unknown as NavigateFn);
}
