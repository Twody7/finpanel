import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { I18nextProvider } from "react-i18next";
import i18n from "@/shared/i18n";
import { NavigateContext, type NavigateFn } from "@/app/navigate";
import { ThemeProvider } from "@/app/theme";
import { ToastProvider } from "@/shared/ui/Toast";

export function TestProviders({
  children,
  navigate,
  queryClient: injected,
}: {
  children: ReactNode;
  navigate?: NavigateFn;
  /** Supply a client to inspect or pre-seed the cache from a test. */
  queryClient?: QueryClient;
}) {
  const queryClient =
    injected ??
    new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
  return (
    <QueryClientProvider client={queryClient}>
      <I18nextProvider i18n={i18n}>
        <NavigateContext.Provider value={navigate ?? (() => {})}>
          <ThemeProvider>
            <ToastProvider>{children}</ToastProvider>
          </ThemeProvider>
        </NavigateContext.Provider>
      </I18nextProvider>
    </QueryClientProvider>
  );
}

/**
 * Alias for `render(ui, { wrapper: Providers })`, where the caller has no `navigate` or
 * `queryClient` to inject and just wants every provider present. Every other test in the
 * suite renders `<TestProviders>{ui}</TestProviders>` directly instead; both names point at
 * the same component.
 */
export const Providers = TestProviders;
