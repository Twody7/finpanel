import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ContentWidthProvider } from "@/shared/contentWidth";
import { CategoriesTab } from "./CategoriesTab";
import { TestProviders } from "@/test/providers";
import { server, http, HttpResponse, problem } from "@/test/server";
import { CATEGORIES } from "@/features/expenses/fixtures";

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

test("the details panel shows the first category, follows a click, and passes on when its category is archived", async () => {
  const list = CATEGORIES.filter((c) => !c.archived_at);
  let gone: string | null = null;
  server.use(
    http.get("/api/v1/categories", () =>
      HttpResponse.json(list.filter((c) => c.id !== gone)),
    ),
    http.delete("/api/v1/categories/:id", ({ params }) => {
      gone = params.id as string;
      return new HttpResponse(null, { status: 204 });
    }),
  );
  render(
    <TestProviders>
      <CategoriesTab />
    </TestProviders>,
  );
  const user = userEvent.setup();
  // Never an empty panel: the first category until another is picked.
  expect(
    await screen.findByRole("region", { name: "Details for Food" }),
  ).toBeInTheDocument();
  await user.click(screen.getByDisplayValue("Health"));
  expect(
    screen.getByRole("region", { name: "Details for Health" }),
  ).toBeInTheDocument();
  expect(screen.getByDisplayValue("Health").closest("tr")).toHaveAttribute(
    "aria-current",
    "true",
  );
  await user.click(screen.getByRole("button", { name: "Archive Health" }));
  expect(
    await screen.findByRole("region", { name: "Details for Child health" }),
  ).toBeInTheDocument();
});

test("in a page column too narrow for the panel (a docked guide beside it), rows open a dialog instead", async () => {
  // A wide window: the old viewport rule would have shown the panel.
  const realRect = HTMLElement.prototype.getBoundingClientRect;
  HTMLElement.prototype.getBoundingClientRect = function () {
    return { width: this.tagName === "MAIN" ? 700 : 0 } as DOMRect;
  };
  try {
    server.use(
      http.get("/api/v1/categories", () =>
        HttpResponse.json(CATEGORIES.filter((c) => !c.archived_at)),
      ),
    );
    render(
      <TestProviders>
        <ContentWidthProvider>
          {(ref) => (
            <main ref={ref}>
              <CategoriesTab />
            </main>
          )}
        </ContentWidthProvider>
      </TestProviders>,
    );
    expect(await screen.findByDisplayValue("Health")).toBeInTheDocument();
    expect(
      screen.queryByRole("region", { name: /^Details for/ }),
    ).not.toBeInTheDocument();
    // And no empty column kept for it.
    expect(document.querySelector("main > div")?.className).not.toMatch(
      /grid-cols-/,
    );
  } finally {
    HTMLElement.prototype.getBoundingClientRect = realRect;
  }
});

test("a linked category is selected and its unit input focused", async () => {
  const list = CATEGORIES.filter((c) => !c.archived_at).map((c) =>
    c.name === "Health" ? { ...c, is_utility: true } : c,
  );
  const scroll = vi.fn();
  Element.prototype.scrollIntoView = scroll;
  const health = list.find((c) => c.name === "Health")!;
  server.use(http.get("/api/v1/categories", () => HttpResponse.json(list)));
  render(
    <TestProviders>
      <CategoriesTab linkedId={health.id} />
    </TestProviders>,
  );
  expect(await screen.findByLabelText("Unit for Health")).toHaveFocus();
  expect(
    screen.getByRole("region", { name: "Details for Health" }),
  ).toBeInTheDocument();
  expect(scroll).toHaveBeenCalled();
});
