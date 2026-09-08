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
