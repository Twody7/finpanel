import type { ReactNode } from "react";
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { server } from "@/test/server";
import { useRuleMutations } from "./useRuleMutations";

const saved = {
  rule: {
    id: "r1",
    pattern: "corner grocer",
    action: "categorise",
    category_ids: ["c-food"],
    month_shift: { months_earlier: 0, next_month_from_day: null },
    is_recurring: false,
    enabled: true,
    paused: false,
    matched_this_year: 2,
    last_match: "2026-09-27",
    created_at: "2026-01-01T00:00:00Z",
  },
  applied: 0,
  applied_ids: [],
};

test("an update refetches the transactions list and the other expenses queries", async () => {
  server.use(http.patch("/api/v1/rules/r1", () => HttpResponse.json(saved)));
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const fetches = { txns: 0, counts: 0 };
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const { result } = renderHook(
    () => {
      useQuery({
        queryKey: ["expenses", "txns", { month: "2026-09" }],
        queryFn: async () => ++fetches.txns,
      });
      useQuery({
        queryKey: ["expenses", "counts", "2026-09"],
        queryFn: async () => ++fetches.counts,
      });
      return useRuleMutations();
    },
    { wrapper },
  );
  await waitFor(() => expect(fetches).toEqual({ txns: 1, counts: 1 }));
  await act(async () => {
    await result.current.update.mutateAsync({
      id: "r1",
      patch: { action: "exclude", apply: true },
    });
  });
  await waitFor(() => expect(fetches).toEqual({ txns: 2, counts: 2 }));
});
