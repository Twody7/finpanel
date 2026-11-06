import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TestProviders } from "@/test/providers";
import { http, HttpResponse, server } from "@/test/server";
import { settingsFixture } from "./fixtures";
import { RecurringBillDialog } from "./RecurringBillDialog";

const [, , carRule, taxBill] = settingsFixture().expectations;
if (!carRule || !taxBill) throw new Error("fixture");

const renderDialog = (bill?: typeof carRule, onClose: () => void = () => {}) =>
  render(
    <TestProviders>
      <RecurringBillDialog open onClose={onClose} bill={bill} currency="EUR" />
    </TestProviders>,
  );

test("Add posts the name, amount and schedule, then closes", async () => {
  let body: unknown;
  server.use(
    http.post("/api/v1/rules/bills", async ({ request }) => {
      body = await request.json();
      return HttpResponse.json({}, { status: 201 });
    }),
  );
  const onClose = vi.fn();
  renderDialog(undefined, onClose);
  const user = userEvent.setup();
  await user.type(screen.getByLabelText(/^name/i), "Quarterly tax");
  await user.type(screen.getByLabelText(/^amount/i), "300");
  await user.click(screen.getByRole("radio", { name: "Every 3 months" }));
  await user.click(screen.getByRole("radio", { name: "February" }));
  await user.click(screen.getByRole("button", { name: "Add" }));
  await vi.waitFor(() => expect(onClose).toHaveBeenCalled());
  expect(body).toEqual({
    label: "Quarterly tax",
    amount: "300",
    schedule: { frequency: "quarterly", due_month: 2 },
  });
});

test("Add is refused on blur with an empty name or a zero amount, and a missing month on submit", async () => {
  let sent = 0;
  server.use(
    http.post("/api/v1/rules/bills", () => {
      sent += 1;
      return HttpResponse.json({}, { status: 201 });
    }),
  );
  renderDialog();
  const user = userEvent.setup();
  const name = screen.getByLabelText(/^name/i);
  await user.click(name);
  await user.tab();
  expect(await screen.findByText("Give it a name.")).toBeInTheDocument();
  await user.type(screen.getByLabelText(/^amount/i), "0");
  await user.tab();
  expect(
    await screen.findByText(/enter an amount above zero/i),
  ).toBeInTheDocument();
  await user.type(name, "Car insurance");
  await user.clear(screen.getByLabelText(/^amount/i));
  await user.type(screen.getByLabelText(/^amount/i), "480");
  await user.click(screen.getByRole("radio", { name: "Every year" }));
  await user.click(screen.getByRole("button", { name: "Add" }));
  expect(await screen.findByText("Pick the month it's due.")).toBeVisible();
  expect(sent).toBe(0);
});

test("Cancel sits left of Add", () => {
  renderDialog();
  const cancel = screen.getByRole("button", { name: "Cancel" });
  const add = screen.getByRole("button", { name: "Add" });
  expect(
    cancel.compareDocumentPosition(add) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
});

test("editing a hand-added bill sends only what changed", async () => {
  let body: unknown;
  let url = "";
  server.use(
    http.patch("/api/v1/rules/bills/:id", async ({ request, params }) => {
      url = String(params.id);
      body = await request.json();
      return HttpResponse.json({});
    }),
  );
  const onClose = vi.fn();
  renderDialog(taxBill, onClose);
  const user = userEvent.setup();
  const amount = screen.getByLabelText(/^amount/i);
  expect(amount).toHaveValue("300.00");
  await user.clear(amount);
  await user.type(amount, "320.50");
  await user.click(screen.getByRole("button", { name: "Save" }));
  await vi.waitFor(() => expect(onClose).toHaveBeenCalled());
  expect(url).toBe("r-tax");
  expect(body).toEqual({ amount: "320.50" });
});

test("a rule's bill edits its schedule only, through the rule", async () => {
  let body: unknown;
  let url = "";
  server.use(
    http.patch("/api/v1/rules/:id", async ({ request, params }) => {
      url = String(params.id);
      body = await request.json();
      return HttpResponse.json({});
    }),
  );
  const onClose = vi.fn();
  renderDialog(carRule, onClose);
  const user = userEvent.setup();
  expect(screen.queryByLabelText(/^amount/i)).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /delete/i })).toBeNull();
  expect(screen.getByText("Car insurance")).toBeInTheDocument();
  await user.click(screen.getByRole("radio", { name: "June" }));
  await user.click(screen.getByRole("button", { name: "Save" }));
  await vi.waitFor(() => expect(onClose).toHaveBeenCalled());
  expect(url).toBe("r-car");
  expect(body).toEqual({
    schedule: { frequency: "yearly", due_month: 6 },
    apply: false,
  });
});

test("a rule's bill saved unchanged sends nothing", async () => {
  let sent = 0;
  server.use(
    http.patch("/api/v1/rules/:id", () => {
      sent += 1;
      return HttpResponse.json({});
    }),
  );
  const onClose = vi.fn();
  renderDialog(carRule, onClose);
  await userEvent.setup().click(screen.getByRole("button", { name: "Save" }));
  await vi.waitFor(() => expect(onClose).toHaveBeenCalled());
  expect(sent).toBe(0);
});

test("custom with no month ticked focuses the first month", async () => {
  renderDialog();
  const user = userEvent.setup();
  await user.type(screen.getByLabelText(/^name/i), "Water");
  await user.type(screen.getByLabelText(/^amount/i), "75");
  await user.click(screen.getByRole("radio", { name: "Custom" }));
  await user.click(screen.getByRole("button", { name: "Add" }));
  expect(await screen.findByText("Pick at least one month.")).toBeVisible();
  expect(screen.getByRole("button", { name: "January" })).toHaveFocus();
});

test("Delete asks first, then removes the bill", async () => {
  let deleted = "";
  server.use(
    http.delete("/api/v1/rules/:id", ({ params }) => {
      deleted = String(params.id);
      return new HttpResponse(null, { status: 204 });
    }),
  );
  const onClose = vi.fn();
  renderDialog(taxBill, onClose);
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Delete" }));
  expect(deleted).toBe("");
  const confirm = await screen.findByRole("dialog", {
    name: "Delete Quarterly tax?",
  });
  await user.click(
    within(confirm).getByRole("button", { name: "Delete bill" }),
  );
  await vi.waitFor(() => expect(onClose).toHaveBeenCalled());
  expect(deleted).toBe("r-tax");
});
