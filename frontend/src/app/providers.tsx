import { useState, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { isApiError } from "@/shared/api/errors";
import { ToastProvider } from "@/shared/ui/Toast";
import { ErrorBoundary } from "./ErrorBoundary";
import { AppCrashPage } from "./ErrorPages";
import { ThemeProvider } from "./theme";

export function Providers({ children }: { children: ReactNode }) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            retry: (n, e) => !(isApiError(e) && e.status < 500) && n < 2,
          },
        },
      }),
  );
  return (
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <ToastProvider>
          <ErrorBoundary fallback={<AppCrashPage />}>{children}</ErrorBoundary>
        </ToastProvider>
      </ThemeProvider>
    </QueryClientProvider>
  );
}
