import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TestProviders } from "@/test/providers";
import { http, HttpResponse, problem, server } from "@/test/server";
import { powerWithFigures } from "./fixtures";
import { UtilityTable } from "./UtilityTable";

const POWER = powerWithFigures();

/** The table with Power's 2026, every PUT recorded as `month → body`. */
function show(opts: { fail?: boolean } = {}) {
  const sent: { month: string; body: unknown }[] = [];
  server.use(
    http.put(
      "/api/v1/utilities/:id/months/:month",
      async ({ params, request }) => {
        sent.push({ month: String(params.month), body: await request.json() });
        if (opts.fail) return problem(500, "server-error", "Try again later.");
        return new HttpResponse(null, { status: 204 });
      },
    ),
  );
  render(
    <TestProviders>
      <UtilityTable
        utility={POWER}
        year={2026}
        currency="EUR"
        currentMonth="2026-10"
        month="2026-03"
        onMonth={() => {}}
        layout="across"
        covered={new Set()}
      />
    </TestProviders>,
  );
  return { sent, user: userEvent.setup() };
}

const input = (name: string) =>
  screen.getByRole("textbox", { name: `Used in ${name} 2026, kWh` });

test("shows the stored reading in the household's format", () => {
  show();
  expect(input("February")).toHaveValue("1,412.5");
  expect(input("March")).toHaveValue("312");
  // No placeholder: an empty box means no reading.
  expect(input("April")).toHaveValue("");
  expect(input("April")).not.toHaveAttribute("placeholder");
  expect(input("April")).toHaveAttribute("inputmode", "decimal");
});

test("saves on blur and on Enter once", async () => {
  const { sent, user } = show();
  await user.clear(input("March"));
  await user.type(input("March"), "300{Enter}");
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]).toEqual({
    month: "2026-03",
    body: { consumption: "300" },
  });
  // Enter keeps focus; a second Enter and the blur after it send nothing new.
  expect(input("March")).toHaveFocus();
  await user.keyboard("{Enter}");
  await user.tab();
  expect(input("April")).toHaveFocus();
  await user.type(input("April"), "1,250.5");
  await user.tab();
  await waitFor(() => expect(sent).toHaveLength(2));
  expect(sent[1]).toEqual({
    month: "2026-04",
    body: { consumption: "1250.5" },
  });
});

test("unchanged value sends nothing", async () => {
  const { sent, user } = show();
  await user.click(input("March"));
  await user.tab();
  await user.clear(input("April"));
  await user.tab();
  await user.clear(input("March"));
  await user.type(input("March"), "312.0");
  await user.tab();
  await new Promise((r) => setTimeout(r, 20));
  expect(sent).toEqual([]);
});

test("empty sends null", async () => {
  const { sent, user } = show();
  await user.clear(input("March"));
  await user.tab();
  await waitFor(() =>
    expect(sent).toEqual([{ month: "2026-03", body: { consumption: null } }]),
  );
  expect(input("March")).toHaveValue("");
});

test("Esc restores", async () => {
  const { sent, user } = show();
  await user.clear(input("March"));
  await user.type(input("March"), "-4");
  await user.tab();
  expect(input("March")).toHaveAttribute("aria-invalid", "true");
  await user.click(input("March"));
  await user.keyboard("{Escape}");
  expect(input("March")).toHaveValue("312");
  expect(input("March")).not.toHaveAttribute("aria-invalid");
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  await user.tab();
  expect(sent).toEqual([]);
});

test("invalid shows the month-named error under the table on blur, not while typing, and sends nothing", async () => {
  const { sent, user } = show();
  await user.clear(input("March"));
  await user.type(input("March"), "abc");
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  expect(input("March")).not.toHaveAttribute("aria-invalid");
  await user.tab();
  const alert = screen.getByRole("alert");
  expect(alert).toHaveTextContent("Mar: Enter a number, 0 or more.");
  expect(input("March")).toHaveAttribute("aria-invalid", "true");
  expect(input("March")).toHaveAccessibleDescription(
    "Mar: Enter a number, 0 or more.",
  );
  // What was typed stays, so it can be fixed.
  expect(input("March")).toHaveValue("abc");
  // Under the table, not inside it.
  expect(screen.getByRole("table").contains(alert)).toBe(false);

  await user.clear(input("April"));
  await user.type(input("April"), "0,12345");
  await user.tab();
  expect(
    screen.getByText("Apr: Up to 4 decimals.", { exact: false }),
  ).toBeInTheDocument();
  expect(sent).toEqual([]);

  // Fixed, the error goes and the value is sent.
  await user.clear(input("March"));
  await user.type(input("March"), "310");
  await user.tab();
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(
    screen.queryByText("Mar: Enter a number, 0 or more."),
  ).not.toBeInTheDocument();
});

test("server error keeps the text and says Couldn't save", async () => {
  const { sent, user } = show({ fail: true });
  await user.clear(input("March"));
  await user.type(input("March"), "305");
  await user.tab();
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Mar: Couldn't save. Try again later.",
  );
  expect(input("March")).toHaveValue("305");
  expect(input("March")).toHaveAttribute("aria-invalid", "true");
  // The next commit retries.
  await user.click(input("March"));
  await user.tab();
  await waitFor(() => expect(sent).toHaveLength(2));
});

test('announces "March saved"', async () => {
  const { user } = show();
  await user.clear(input("March"));
  await user.type(input("March"), "320");
  await user.tab();
  const card = screen.getByRole("region", { name: "By month" });
  await waitFor(() =>
    expect(within(card).getByRole("status")).toHaveTextContent("March saved"),
  );
});

test("no input for future months", () => {
  show();
  expect(input("October")).toBeInTheDocument();
  expect(
    screen.queryByRole("textbox", { name: "Used in November 2026, kWh" }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole("textbox", { name: "Used in December 2026, kWh" }),
  ).not.toBeInTheDocument();
});
