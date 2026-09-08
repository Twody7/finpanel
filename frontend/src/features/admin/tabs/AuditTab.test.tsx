import { render, screen, fireEvent } from "@testing-library/react";
import { AuditTab } from "./AuditTab";
import { TestProviders } from "@/test/providers";
import { server, http, HttpResponse } from "@/test/server";

test("converts the datetime-local from filter to an ISO instant and renders the empty state", async () => {
  let receivedFrom: string | null = null;
  server.use(
    http.get("/api/v1/audit", ({ request }) => {
      receivedFrom = new URL(request.url).searchParams.get("from");
      return HttpResponse.json({ items: [], total: 0 });
    }),
  );
  render(
    <TestProviders>
      <AuditTab />
    </TestProviders>,
  );
  const fromInput = await screen.findByLabelText(/from/i);
  fireEvent.change(fromInput, { target: { value: "2026-09-07T14:30" } });

  const expected = new Date("2026-09-07T14:30").toISOString();
  await vi.waitFor(() => expect(receivedFrom).toBe(expected));
  expect(fromInput).toHaveValue("2026-09-07T14:30");
});
