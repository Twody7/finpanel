import { renderHook, waitFor } from "@testing-library/react";
import { TestProviders } from "@/test/providers";
import { server, http, HttpResponse } from "@/test/server";
import { useAccountMutations } from "./useAccounts";

test("archiving posts to the archive route and never issues a DELETE", async () => {
  const seen: string[] = [];
  server.use(
    http.post("/api/v1/accounts/:id/archive", ({ request }) => {
      seen.push(request.method);
      return new HttpResponse(null, { status: 204 });
    }),
    http.delete("/api/v1/accounts/:id", ({ request }) => {
      seen.push(request.method);
      return new HttpResponse(null, { status: 204 });
    }),
  );
  const { result } = renderHook(() => useAccountMutations(), {
    wrapper: TestProviders,
  });
  await result.current.archive.mutateAsync({ id: "a1", name: "Joint" });
  await waitFor(() => expect(seen).toEqual(["POST"]));
});
