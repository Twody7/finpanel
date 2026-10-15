import type { Mock } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { server } from "@/test/server";
import { TestProviders } from "@/test/providers";
import { txn, year } from "../fixtures";
import { MonthDialog } from "./MonthDialog";

/** The dialog's own status lines: while it is open, the toasts' live region sits inside it too. */
const ownStatus = (dialog: HTMLElement) =>
  within(dialog)
    .queryAllByRole("status")
    .filter((el) => !el.closest("[data-toasts]"));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 9, 5) });
});
afterEach(() => {
  vi.useRealTimers();
});

const booked = txn({
  id: "t1",
  description: "EDP",
  amount: "-61.0200",
  effective_date: "2026-07-12",
  counts_in_month: "2026-07",
});

function setup(
  row = booked,
  onSave: Mock<(m: string | null) => void | Promise<void>> = vi.fn(),
) {
  const onClose = vi.fn();
  render(
    <TestProviders>
      <MonthDialog open row={row} onClose={onClose} onSave={onSave} />
    </TestProviders>,
  );
  return { onClose, onSave, user: userEvent.setup() };
}

test("offers 12 months either side of the booked month, newest first, never a future month", () => {
  setup();
  const select = screen.getByLabelText("Counts in");
  const options = within(select).getAllByRole("option");
  expect(options).toHaveLength(16);
  expect(options[0]).toHaveValue("2026-10");
  expect(options[15]).toHaveValue("2025-07");
  expect(screen.getByRole("option", { name: "July 2026 (booked)" })).toBe(
    options[3],
  );
  expect(select).toHaveValue("2026-07");
});

test("names the entry in a context line", () => {
  setup();
  const dialog = screen.getByRole("dialog", { name: "Count in another month" });
  expect(dialog).toHaveTextContent(/EDP · .*61\.02.* · booked 12 Jul/);
});

test("Save is off until the month changes, then saves it", async () => {
  const { user, onSave } = setup();
  const save = screen.getByRole("button", { name: "Save" });
  expect(save).toBeDisabled();
  await user.selectOptions(screen.getByLabelText("Counts in"), "2026-05");
  await user.click(save);
  expect(onSave).toHaveBeenCalledWith("2026-05");
});

test("choosing the booked month resets it", async () => {
  const { user, onSave } = setup({
    ...booked,
    counts_in_month: "2026-05",
    counts_in_source: "manual",
  });
  await user.selectOptions(screen.getByLabelText("Counts in"), "2026-07");
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect(onSave).toHaveBeenCalledWith(null);
});

test("Reset to booked month is not offered for a month the booking decides", () => {
  setup();
  expect(
    screen.queryByRole("button", { name: "Reset to booked month" }),
  ).not.toBeInTheDocument();
});

test("Reset to booked month shows for a hand-set month and saves null", async () => {
  const { user, onSave } = setup({
    ...booked,
    counts_in_month: "2026-05",
    counts_in_source: "manual",
  });
  const reset = screen.getByRole("button", { name: "Reset to booked month" });
  // A real button, not bare text.
  expect(reset).toHaveClass("border-border-strong");
  await user.click(reset);
  expect(onSave).toHaveBeenCalledWith(null);
});

test("a rule that shifts the month changes the reset wording and pins the booked month", async () => {
  server.use(
    http.get("/api/v1/rules", () =>
      HttpResponse.json([
        {
          id: "r1",
          pattern: "edp",
          action: "categorise",
          month_shift: { months_earlier: 1, next_month_from_day: null },
        },
      ]),
    ),
  );
  const row = {
    ...booked,
    rule: { id: "r1", pattern: "edp" },
    counts_in_month: "2026-05",
    counts_in_source: "manual" as const,
  };
  const { user, onSave } = setup(row);
  await user.click(
    await screen.findByRole("button", { name: "Use the rule’s month" }),
  );
  expect(onSave).toHaveBeenCalledWith(null);
  onSave.mockClear();
  await user.selectOptions(screen.getByLabelText("Counts in"), "2026-07");
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect(onSave).toHaveBeenCalledWith("2026-07");
});

test("an imported month shows the notice under the select", async () => {
  server.use(
    http.get("/api/v1/expenses/year", () =>
      HttpResponse.json(
        year({
          months: year().months.map((m) =>
            m.month === "2026-05" ? { ...m, source: "imported" as const } : m,
          ),
        }),
      ),
    ),
  );
  const { user } = setup();
  const dialog = screen.getByRole("dialog");
  expect(ownStatus(dialog)).toHaveLength(0);
  await user.selectOptions(screen.getByLabelText("Counts in"), "2026-05");
  await waitFor(() => expect(ownStatus(dialog)).toHaveLength(1));
  const note = ownStatus(dialog)[0]!;
  expect(note).toHaveTextContent(
    "May 2026 was imported from a spreadsheet, so its totals stay as they are.",
  );
});

test("a failed save shows the error inside the dialog and keeps it open", async () => {
  const { user, onClose } = setup(
    booked,
    vi.fn().mockRejectedValue(new Error("nope")),
  );
  await user.selectOptions(screen.getByLabelText("Counts in"), "2026-05");
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect(await screen.findByRole("alert")).toBeInTheDocument();
  expect(onClose).not.toHaveBeenCalled();
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Save" })).toBeEnabled(),
  );
});
