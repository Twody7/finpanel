import { act, screen, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { server } from "@/test/server";
import { counts, page, txn } from "../fixtures";
import { renderExpenses } from "../testing";

const rows = [
  txn({ id: "t1", description: "Corner Grocer", amount: "-42.1000" }),
  txn({
    id: "t3",
    description: "EDP",
    amount: "-61.0200",
    classification: "categorised",
    category_id: "c-food",
  }),
];

beforeEach(() => {
  server.use(
    http.get("/api/v1/transactions", () =>
      HttpResponse.json(page(rows, { total: 2 })),
    ),
    http.get("/api/v1/transactions/counts", () =>
      HttpResponse.json(
        counts({
          triage: 1,
          rule: 0,
          all: 2,
          latest_unsorted_month: "2026-09",
        }),
      ),
    ),
  );
});

const rowOf = async (text: string) => {
  const grid = await screen.findByRole("grid", { name: "Transactions" });
  return within(grid).getByText(text).closest("tr")!;
};

describe("desktop", () => {
  test("a categorised row in To categorise is marked done", async () => {
    renderExpenses("/expenses?month=2026-09&view=triage");
    const done = await rowOf("EDP");
    expect(done).toHaveClass("bg-success/10");
    expect(within(done).getByText("Categorised")).toHaveClass("sr-only");
    expect(within(done).getByText("EDP")).toHaveClass("text-text");
    const box = within(done).getByRole("checkbox", { name: "Select EDP" });
    // The real checkbox, unstyled by sr-only itself: only its wrapper hides and reveals it.
    expect(box).not.toHaveClass("sr-only");
    expect(box.parentElement).toHaveClass("sr-only", "group-hover:not-sr-only");
    // Green on the fill: `success` is the text-readable green; `success-text` is no colour.
    const check = done.querySelector("svg")!.parentElement!;
    expect(check).toHaveClass("text-success");
    expect(check).not.toHaveClass("text-success-text");
    const todo = await rowOf("Corner Grocer");
    expect(todo).not.toHaveClass("bg-success/10");
    expect(within(todo).queryByText("Categorised")).not.toBeInTheDocument();
  });

  test.each(["all", "rule"])("the %s view keeps today's look", async (view) => {
    renderExpenses(`/expenses?month=2026-09&view=${view}`);
    const row = await rowOf("EDP");
    expect(row).not.toHaveClass("bg-success/10");
    expect(within(row).queryByText("Categorised")).not.toBeInTheDocument();
  });

  test("a selected done row keeps the primary tint and still toggles", async () => {
    const { user } = renderExpenses("/expenses?month=2026-09&view=triage");
    const done = await rowOf("EDP");
    const box = within(done).getByRole("checkbox", { name: "Select EDP" });
    await user.click(box);
    expect(done).toHaveClass("bg-primary-subtle");
    expect(done).not.toHaveClass("bg-success/10");
    expect(box).toBeChecked();
    await user.click(box);
    expect(done).toHaveClass("bg-success/10");
    box.focus();
    await user.keyboard(" ");
    expect(box).toBeChecked();
    expect(box).toHaveAttribute("aria-label", "Select EDP");
  });

  test("the active done row still carries the bar", async () => {
    renderExpenses("/expenses?month=2026-09&view=triage");
    const done = await rowOf("EDP");
    act(() => within(done).getByRole("combobox").focus());
    expect(done.className).toContain("shadow-[inset_3px_0_0");
    expect(done).toHaveClass("bg-success/10");
  });
});

describe("phone", () => {
  beforeEach(() => {
    window.matchMedia = ((q: string) => ({
      matches: false,
      media: q,
      addEventListener() {},
      removeEventListener() {},
    })) as never;
  });
  afterEach(() => {
    window.matchMedia = ((q: string) => ({
      matches: /min-width/.test(q),
      media: q,
      addEventListener() {},
      removeEventListener() {},
    })) as never;
  });

  test("a categorised row is marked done in To categorise only", async () => {
    renderExpenses("/expenses?month=2026-09&view=triage");
    const done = (await screen.findByText("EDP")).closest("li")!;
    expect(done).toHaveClass("bg-success/10");
    expect(within(done).getByText("Categorised")).toHaveClass("sr-only");
    expect(within(done).getByText("EDP")).toHaveClass("text-text");
    expect(done.querySelector("svg")).toHaveClass("text-success");
    const todo = screen.getByText("Corner Grocer").closest("li")!;
    expect(todo).not.toHaveClass("bg-success/10");
    expect(within(todo).queryByText("Categorised")).not.toBeInTheDocument();
  });

  test("the All view keeps today's look", async () => {
    renderExpenses("/expenses?month=2026-09&view=all");
    const row = (await screen.findByText("EDP")).closest("li")!;
    expect(row).not.toHaveClass("bg-success/10");
    expect(within(row).queryByText("Categorised")).not.toBeInTheDocument();
  });

  test("a selected done row keeps the primary tint", async () => {
    const { user } = renderExpenses("/expenses?month=2026-09&view=triage");
    await user.click(await screen.findByRole("button", { name: /Select/ }));
    const done = (await screen.findByText("EDP")).closest("li")!;
    await user.click(within(done).getByRole("checkbox"));
    expect(done).toHaveClass("bg-primary-subtle");
    expect(done).not.toHaveClass("bg-success/10");
  });
});
