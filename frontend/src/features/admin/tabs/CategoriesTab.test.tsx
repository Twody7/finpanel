import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { CategoriesTab } from "./CategoriesTab";
import { TestProviders } from "@/test/providers";
import { server, http, HttpResponse, problem } from "@/test/server";

test("shows the create-conflict detail in an alert", async () => {
  server.use(
    http.get("/api/v1/categories", () => HttpResponse.json([])),
    http.post("/api/v1/categories", () =>
      problem(409, "conflict", "A category named 'Pets' already exists"),
    ),
  );
  render(
    <TestProviders>
      <CategoriesTab />
    </TestProviders>,
  );
  const user = userEvent.setup();
  await user.click(
    await screen.findByRole("button", { name: /add category/i }),
  );
  await user.type(screen.getByLabelText(/new category name/i), "Pets{enter}");
  expect(await screen.findByRole("alert")).toHaveTextContent(
    /a category named 'pets' already exists/i,
  );
});

test("archiving offers an Undo that restores the category", async () => {
  let archived = false;
  let restored = false;
  const rent = {
    id: "c1",
    name: "Rent",
    emoji: "🏠",
    kind: "expense",
    is_utility: false,
    position: 0,
    archived_at: null,
  };
  server.use(
    http.get("/api/v1/categories", () =>
      HttpResponse.json(archived && !restored ? [] : [rent]),
    ),
    http.delete("/api/v1/categories/:id", () => {
      archived = true;
      return new HttpResponse(null, { status: 204 });
    }),
    http.post("/api/v1/categories/:id/restore", () => {
      restored = true;
      return HttpResponse.json(rent);
    }),
  );
  render(
    <TestProviders>
      <CategoriesTab />
    </TestProviders>,
  );
  const user = userEvent.setup();
  await user.click(
    await screen.findByRole("button", { name: /archive rent/i }),
  );
  await vi.waitFor(() => expect(archived).toBe(true));
  // Reversible, so an Undo in the toast rather than a confirm dialog in front of it.
  await user.click(await screen.findByRole("button", { name: /^undo$/i }));
  await vi.waitFor(() => expect(restored).toBe(true));
});
