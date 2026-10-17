import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { I18nextProvider } from "react-i18next";
import i18n from "@/shared/i18n";
import { GuideProvider } from "@/app/guide";
import { NavigateContext, type NavigateFn } from "@/app/navigate";
import { ThemeProvider } from "@/app/theme";
import { ToastProvider } from "@/shared/ui/Toast";
import { SyncTrackingProvider } from "@/features/accounts/SyncTrackingProvider";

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
            <ToastProvider>
              <GuideProvider>
                {/* The signed-in shell's sync tracker (see router.tsx). */}
                <SyncTrackingProvider>{children}</SyncTrackingProvider>
              </GuideProvider>
            </ToastProvider>
          </ThemeProvider>
        </NavigateContext.Provider>
      </I18nextProvider>
    </QueryClientProvider>
  );
}
