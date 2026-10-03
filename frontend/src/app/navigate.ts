import { createContext, useContext } from "react";
import { useNavigate } from "@tanstack/react-router";

export type NavigateFn = (opts: {
  to: string;
  search?: (prev: Record<string, unknown>) => Record<string, unknown>;
}) => void;

export const NavigateContext = createContext<NavigateFn | null>(null);

export function useNavigateFn(): NavigateFn {
  const override = useContext(NavigateContext);
  // eslint-disable-next-line react-hooks/rules-of-hooks
  return override ?? (useNavigate() as unknown as NavigateFn);
}
