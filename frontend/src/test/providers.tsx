import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { I18nextProvider } from "react-i18next";
import i18n from "@/shared/i18n";
import { NavigateContext, type NavigateFn } from "@/app/navigate";
import { ToastProvider } from "@/shared/ui/Toast";

export function TestProviders({
  children,
  navigate,
}: {
  children: ReactNode;
  navigate?: NavigateFn;
}) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return (
    <QueryClientProvider client={queryClient}>
      <I18nextProvider i18n={i18n}>
        <NavigateContext.Provider value={navigate ?? (() => {})}>
          <ToastProvider>{children}</ToastProvider>
        </NavigateContext.Provider>
      </I18nextProvider>
    </QueryClientProvider>
  );
}
