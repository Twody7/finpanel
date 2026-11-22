import { act, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient } from "@tanstack/react-query";
import userEvent from "@testing-library/user-event";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { year as expensesYear } from "@/features/expenses/fixtures";
import { TestProviders } from "@/test/providers";
import { http, HttpResponse, problem, server } from "@/test/server";
import type { UtilitiesOut } from "../api";
import {
  HEATING_ID,
  utilitiesFixture,
  utilityFixture,
  WATER_ID,
  yearMonths,
} from "../fixtures";
import { validateUtilitiesSearch } from "../search";
import { UtilitiesPage } from "../UtilitiesPage";
import { ImportDialog } from "./ImportDialog";
import { ReviewStep } from "./ReviewStep";
import type { Preview } from "./importState";

// Invented utilities, sheets and figures only.
const POWER = utilityFixture();
const WATER = utilityFixture({
  category_id: WATER_ID,
  name: "Water",
  emoji: "💧",
  unit: "m³",
});
const GAS = utilityFixture({
  category_id: HEATING_ID,
  name: "Gas",
  emoji: "🔥",
  unit: "m³",
});

type Line = Preview["sheets"][number]["lines"][number];
const line = (label: string, o: Partial<Line> = {}): Line => ({
  label,
  values: {},
  texts: { "0": label },
  formula_cells: [],
  unreadable_cells: [],
  suggested_category_id: null,
  ...o,
});
const headers = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    index: i,
    text: String.fromCharCode(65 + i),
  }));

/** Power's sheet: B is January, C February, D an Average column. */
const powerSheet = (name = "Power") => ({
  name,
  orientation: "columns" as const,
  headers: headers(4),
  warnings: [],
  lines: [
    line("Month", {
      texts: { "0": "Month", "1": "Jan", "2": "Feb", "3": "Average" },
    }),
    line("kWh", {
      values: { "1": "300.0000", "2": "260.0000", "3": "280.0000" },
    }),
    line("Bill", { values: { "1": "61.2000", "2": "55.0000" } }),
  ],
});

const PREVIEW: Preview = {
  kind: "xlsx",
  delimiter: null,
  decimal_separator: ".",
  sheets: [powerSheet(), powerSheet("Notes")],
  suggested: { Power: POWER.category_id, Notes: null },
};
const ONE_SHEET: Preview = {
  ...PREVIEW,
  sheets: [powerSheet()],
  suggested: { Power: POWER.category_id },
};

/**
 * jsdom's FormData/File are not the ones undici serialises: a jsdom File goes out as an
 * empty part. The component is right; the test swaps in Node's own classes.
 */
async function installNodeMultipart() {
  const { Blob: NodeBlob, File: NodeFile } = (await import(
    /* @vite-ignore */ "node:" + "buffer"
  )) as { Blob: typeof Blob; File: typeof File };
  const NodeFormData = (
    await new Response(new URLSearchParams("a=b")).formData()
  ).constructor as typeof FormData;
  vi.stubGlobal("FormData", NodeFormData);
  vi.stubGlobal("File", NodeFile);
  vi.stubGlobal("Blob", NodeBlob);
  return NodeFile;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 9, 24, 10, 0) });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

type Change = {
  category_id: string;
  month: string;
  field: "consumption" | "paid";
  old: string | null;
  new: string;
  replaces_typed: boolean;
};

/** The API: utilities, the preview, and the commit (dry run and real) with its bodies kept. */
function serve({
  preview = PREVIEW,
  changes = [] as Change[],
  utilities = {
    2026: utilitiesFixture({ utilities: [POWER, WATER] }),
  } as Record<number, UtilitiesOut>,
} = {}) {
  const commits: Record<string, unknown>[] = [];
  const uploads: FormData[] = [];
  server.use(
    http.get("/api/v1/utilities", ({ request }) => {
      const y = Number(new URL(request.url).searchParams.get("year"));
      return HttpResponse.json(utilities[y] ?? utilities[2026]);
    }),
    http.post("/api/v1/utilities/import/preview", async ({ request }) => {
      uploads.push(await request.formData());
      return HttpResponse.json(preview);
    }),
    http.post("/api/v1/utilities/import/commit", async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      commits.push(body);
      return HttpResponse.json(
        { year: body.year, written: changes.length, changes },
        { status: body.dry_run ? 200 : 201 },
      );
    }),
  );
  return { commits, uploads };
}

function renderDialog() {
  const onClose = vi.fn();
  const onDone = vi.fn();
  render(
    <TestProviders>
      <ImportDialog onClose={onClose} onDone={onDone} />
    </TestProviders>,
  );
  return { onClose, onDone, user: userEvent.setup() };
}

type User = ReturnType<typeof userEvent.setup>;

async function upload(user: User, name = "2026.xlsx") {
  const NodeFile = await installNodeMultipart();
  await user.upload(
    screen.getByLabelText("Spreadsheet (.xlsx or .csv)"),
    new NodeFile(["x"], name),
  );
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Next" })).toBeEnabled(),
  );
}

/** A utility's group on the Sheets step, named by its heading. */
const group = (name: string) => screen.getByRole("group", { name });
const sheetSelect = (name: string) =>
  within(group(name)).getByRole("combobox", { name: "Sheet" });
const optionTexts = (select: HTMLElement) =>
  within(select)
    .getAllByRole("option")
    .map((o) => o.textContent);

/** Water not in this file; Power's sheet with kWh as Used, Bill as Paid, B–C as Jan–Feb and
 *  D skipped. */
async function choosePowerSheet(user: User) {
  await user.selectOptions(sheetSelect("💧 Water"), "Not in this file");
  await user.selectOptions(
    screen.getByRole("combobox", { name: "Use row kWh as" }),
    "used",
  );
  await user.selectOptions(
    screen.getByRole("combobox", { name: "Use row Bill as" }),
    "paid",
  );
  await user.selectOptions(
    screen.getByRole("combobox", { name: "Month for column B" }),
    "1",
  );
  await user.click(screen.getByRole("button", { name: "Fill C–D as Feb–Mar" }));
  await user.selectOptions(
    screen.getByRole("combobox", { name: "Month for column D" }),
    "skip",
  );
}

test("year offers this year and last only", async () => {
  serve();
  renderDialog();
  const dialog = screen.getByRole("dialog", { name: "Import a spreadsheet" });
  // The file is the first thing to do: focus starts there.
  expect(screen.getByLabelText("Spreadsheet (.xlsx or .csv)")).toHaveFocus();
  const year = within(dialog).getByRole("radiogroup", {
    name: "Year it holds",
  });
  expect(
    within(year)
      .getAllByRole("radio")
      .map((r) => r.textContent),
  ).toEqual(["2026", "2025"]);
  expect(within(year).getByRole("radio", { name: "2026" })).toHaveAttribute(
    "aria-checked",
    "true",
  );
  expect(within(dialog).getByText("One year per file.")).toBeInTheDocument();
  expect(within(dialog).getByRole("button", { name: "Next" })).toBeDisabled();
  expect(
    within(dialog).getByRole("list", { name: "Import progress" }),
  ).toHaveTextContent(/Upload.*Sheets.*Review/);
});

test("one group per utility asks for its sheet; a sheet named like it is pre-chosen", async () => {
  const { uploads } = serve();
  const { user } = renderDialog();
  await upload(user);
  expect((uploads[0]?.get("file") as File).name).toBe("2026.xlsx");
  await user.click(screen.getByRole("button", { name: "Next" }));
  expect(
    screen.getByText(
      "Choose the sheet that holds each utility. Sheets you don't choose are left out.",
    ),
  ).toBeInTheDocument();
  // In the utilities' order, each named by its heading.
  expect(
    screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent),
  ).toEqual(["⚡ Power", "💧 Water"]);
  const power = sheetSelect("⚡ Power");
  const water = sheetSelect("💧 Water");
  expect(power).toHaveValue("Power");
  // No match: still to choose, never quietly left out.
  expect(water).toHaveValue("");
  expect(water).toHaveAttribute("aria-invalid", "true");
  expect(optionTexts(power)).toEqual(["Power", "Notes", "Not in this file"]);
  expect(optionTexts(water)).toEqual([
    "Choose a sheet",
    "Power · used for ⚡ Power",
    "Notes",
    "Not in this file",
  ]);
  // Only a chosen sheet shows its grid: Notes is nobody's, so it isn't there.
  expect(
    screen.getByRole("region", { name: "Power, sheet Power" }),
  ).toBeInTheDocument();
  expect(screen.queryByRole("region", { name: /Notes/ })).toBeNull();
  // Every row starts at "—".
  expect(
    within(group("⚡ Power")).getByRole("combobox", { name: "Use row kWh as" }),
  ).toHaveValue("none");
  expect(
    within(group("💧 Water")).queryByRole("combobox", {
      name: "Use row kWh as",
    }),
  ).toBeNull();
});

test("no sheet named like any utility: each picks its own, and To finish names the ones left", async () => {
  // A general sheet first, then the utilities' sheets under names nothing matches.
  const general = {
    ...powerSheet("Bills"),
    lines: [line("Rent", { values: { "1": "900.0000", "2": "900.0000" } })],
  };
  serve({
    preview: {
      ...PREVIEW,
      sheets: [
        general,
        powerSheet("Kraft"),
        powerSheet("Vann"),
        powerSheet("Gass"),
      ],
      suggested: { Bills: null, Kraft: null, Vann: null, Gass: null },
    },
    utilities: { 2026: utilitiesFixture({ utilities: [POWER, WATER, GAS] }) },
  });
  const { user } = renderDialog();
  await upload(user);
  await user.click(screen.getByRole("button", { name: "Next" }));
  for (const name of ["⚡ Power", "💧 Water", "🔥 Gas"])
    expect(sheetSelect(name)).toHaveValue("");
  // Every group is a heading and a select: no grid at all yet.
  expect(screen.queryAllByRole("region")).toHaveLength(0);
  const next = screen.getByRole("button", { name: "Next" });
  expect(next).toBeDisabled();
  const toFinish = () => screen.getByText("To finish:").closest("p")!;
  expect(
    within(toFinish())
      .getAllByRole("link")
      .map((a) => a.getAttribute("aria-label")),
  ).toEqual(["Go to ⚡ Power", "Go to 💧 Water", "Go to 🔥 Gas"]);

  await user.selectOptions(sheetSelect("⚡ Power"), "Kraft");
  // Focus stays on the select; the grid opens below it.
  expect(sheetSelect("⚡ Power")).toHaveFocus();
  expect(
    screen.getByRole("region", { name: "Power, sheet Kraft" }),
  ).toBeInTheDocument();
  expect(screen.queryByRole("region", { name: /Bills/ })).toBeNull();
  expect(
    within(group("⚡ Power")).getByText(
      "Choose the row that holds Used, Paid or both.",
    ),
  ).toBeInTheDocument();

  // A link moves to the group still to decide, onto its select.
  await user.click(
    within(toFinish()).getByRole("link", { name: "Go to 💧 Water" }),
  );
  expect(sheetSelect("💧 Water")).toHaveFocus();

  await user.selectOptions(
    screen.getByRole("combobox", { name: "Use row kWh as" }),
    "used",
  );
  await user.selectOptions(
    screen.getByRole("combobox", { name: "Month for column B" }),
    "1",
  );
  await user.click(screen.getByRole("button", { name: "Fill C–D as Feb–Mar" }));
  expect(
    within(toFinish())
      .getAllByRole("link")
      .map((a) => a.textContent),
  ).toEqual(["💧 Water", "🔥 Gas"]);
  // A decided group's link goes to its heading.
  await user.selectOptions(sheetSelect("💧 Water"), "Vann");
  await user.click(
    within(toFinish()).getByRole("link", { name: "Go to 💧 Water" }),
  );
  expect(screen.getByRole("heading", { name: "💧 Water" })).toHaveFocus();
  await user.selectOptions(sheetSelect("💧 Water"), "Not in this file");
  await user.selectOptions(sheetSelect("🔥 Gas"), "Not in this file");
  expect(screen.queryByText("To finish:")).toBeNull();
  expect(next).toBeEnabled();
});

test("one utility not in this file: Next asks for a sheet for at least one", async () => {
  serve({
    preview: ONE_SHEET,
    utilities: { 2026: utilitiesFixture({ utilities: [POWER] }) },
  });
  const { user } = renderDialog();
  await upload(user);
  await user.click(screen.getByRole("button", { name: "Next" }));
  // The heading shows even for one utility: it names what the select is for.
  expect(screen.getByRole("heading", { name: "⚡ Power" })).toBeInTheDocument();
  await user.selectOptions(sheetSelect("⚡ Power"), "Not in this file");
  expect(screen.queryByRole("region")).toBeNull();
  expect(
    screen.getByText("Choose a sheet for at least one utility."),
  ).toBeInTheDocument();
  expect(screen.queryByText("To finish:")).toBeNull();
  expect(screen.getByRole("button", { name: "Next" })).toBeDisabled();
});

test("two utilities can come from one sheet: own rows, shared months, one entry each", async () => {
  const house = {
    name: "House",
    orientation: "columns" as const,
    headers: headers(3),
    warnings: [],
    lines: [
      line("kWh", { values: { "1": "300.0000", "2": "260.0000" } }),
      line("Power €", { values: { "1": "61.2000", "2": "55.0000" } }),
      line("m3", { values: { "1": "9.0000", "2": "8.0000" } }),
      line("Water €", { values: { "1": "12.0000", "2": "11.0000" } }),
    ],
  };
  const { commits } = serve({
    preview: {
      ...PREVIEW,
      sheets: [house],
      suggested: { House: null },
    },
  });
  const { user } = renderDialog();
  await upload(user);
  await user.click(screen.getByRole("button", { name: "Next" }));
  await user.selectOptions(sheetSelect("⚡ Power"), "House");
  expect(optionTexts(sheetSelect("💧 Water"))).toEqual([
    "Choose a sheet",
    "House · used for ⚡ Power",
    "Not in this file",
  ]);
  await user.selectOptions(
    sheetSelect("💧 Water"),
    "House · used for ⚡ Power",
  );
  expect(sheetSelect("💧 Water")).toHaveValue("House");
  expect(
    within(group("⚡ Power")).getByText(
      "Layout and months are shared with 💧 Water.",
    ),
  ).toBeInTheDocument();
  expect(
    within(group("💧 Water")).getByText(
      "Layout and months are shared with ⚡ Power.",
    ),
  ).toBeInTheDocument();
  // Each utility its own copy of the grid, named for it.
  const powerGrid = screen.getByRole("region", { name: "Power, sheet House" });
  const waterGrid = screen.getByRole("region", { name: "Water, sheet House" });

  const power = within(powerGrid);
  const water = within(waterGrid);
  await user.selectOptions(
    power.getByRole("combobox", { name: "Use row kWh as" }),
    "used",
  );
  await user.selectOptions(
    power.getByRole("combobox", { name: "Use row Power € as" }),
    "paid",
  );
  await user.selectOptions(
    water.getByRole("combobox", { name: "Use row m3 as" }),
    "used",
  );
  // The same row in both: a warning in each, never a block.
  await user.selectOptions(
    water.getByRole("combobox", { name: "Use row Power € as" }),
    "paid",
  );
  expect(
    within(group("💧 Water")).getByText(
      "Row Power € is used for ⚡ Power too.",
    ),
  ).toBeInTheDocument();
  expect(
    within(group("⚡ Power")).getByText(
      "Row Power € is used for 💧 Water too.",
    ),
  ).toBeInTheDocument();
  await user.selectOptions(
    water.getByRole("combobox", { name: "Use row Water € as" }),
    "paid",
  );
  expect(screen.queryByText(/is used for .* too/)).toBeNull();

  // A month is the sheet's: chosen in one copy, the other follows.
  await user.selectOptions(
    power.getByRole("combobox", { name: "Month for column B" }),
    "1",
  );
  expect(
    water.getByRole("combobox", { name: "Month for column B" }),
  ).toHaveValue("1");
  await user.click(water.getByRole("button", { name: "Fill C as Feb" }));
  expect(
    power.getByRole("combobox", { name: "Month for column C" }),
  ).toHaveValue("2");

  await user.click(screen.getByRole("button", { name: "Next" }));
  await waitFor(() => expect(commits).toHaveLength(1));
  expect(commits[0]).toMatchObject({
    sheets: [
      {
        sheet: "House",
        category_id: POWER.category_id,
        consumption: { "1": "300.0000", "2": "260.0000" },
        paid: { "1": "61.2000", "2": "55.0000" },
      },
      {
        sheet: "House",
        category_id: WATER_ID,
        consumption: { "1": "9.0000", "2": "8.0000" },
        paid: { "1": "12.0000", "2": "11.0000" },
      },
    ],
  });
});

test("a CSV's one sheet is named by its file, and Review names no source", async () => {
  serve({
    preview: {
      ...ONE_SHEET,
      kind: "csv",
      delimiter: ";",
      sheets: [powerSheet("CSV")],
      suggested: { CSV: null },
    },
    changes: [
      {
        category_id: POWER.category_id,
        month: "2026-01",
        field: "paid",
        old: null,
        new: "61.2000",
        replaces_typed: false,
      },
    ],
  });
  const { user } = renderDialog();
  await upload(user, "readings.csv");
  await user.click(screen.getByRole("button", { name: "Next" }));
  expect(optionTexts(sheetSelect("⚡ Power"))).toEqual([
    "Choose a sheet",
    "readings.csv",
    "Not in this file",
  ]);
  await user.selectOptions(sheetSelect("⚡ Power"), "readings.csv");
  expect(sheetSelect("⚡ Power")).toHaveValue("CSV");
  expect(
    screen.getByRole("region", { name: "Power, sheet readings.csv" }),
  ).toBeInTheDocument();
  await choosePowerSheet(user);
  await user.click(screen.getByRole("button", { name: "Next" }));
  await screen.findByRole("table", { name: "⚡ Power" });
  expect(screen.queryByText(/^From /)).toBeNull();
});

test("Next disabled while a danger alert stands or a month column is unset", async () => {
  serve({ preview: ONE_SHEET });
  const { user } = renderDialog();
  await upload(user);
  await user.click(screen.getByRole("button", { name: "Next" }));
  const next = screen.getByRole("button", { name: "Next" });
  await user.selectOptions(sheetSelect("💧 Water"), "Not in this file");
  // No row chosen yet.
  expect(
    screen.getByText("Choose the row that holds Used, Paid or both."),
  ).toBeInTheDocument();
  expect(next).toBeDisabled();

  await user.selectOptions(
    screen.getByRole("combobox", { name: "Use row kWh as" }),
    "used",
  );
  expect(screen.getByText("kWh is now Used")).toHaveAttribute("role", "status");
  expect(
    screen.getByText("Choose a month for 3 columns, or Skip them."),
  ).toBeInTheDocument();
  expect(next).toBeDisabled();

  // B–D as Oct–Dec: Nov and Dec are still to come.
  await user.selectOptions(
    screen.getByRole("combobox", { name: "Month for column B" }),
    "10",
  );
  await user.click(screen.getByRole("button", { name: "Fill C–D as Nov–Dec" }));
  expect(
    screen.getByText(
      "November and December are still to come. Skip those columns.",
    ),
  ).toBeInTheDocument();
  expect(next).toBeDisabled();

  await user.selectOptions(
    screen.getByRole("combobox", { name: "Month for column C" }),
    "skip",
  );
  await user.selectOptions(
    screen.getByRole("combobox", { name: "Month for column D" }),
    "skip",
  );
  expect(screen.queryByText(/still to come/)).not.toBeInTheDocument();
  expect(
    screen.getByText("Used: kWh · Paid: none · 1 month"),
  ).toBeInTheDocument();
  expect(next).toBeEnabled();
});

test("Review lists only new or changed values, warns about typed readings it replaces, marks months in Expenses", async () => {
  const { commits } = serve({
    preview: ONE_SHEET,
    changes: [
      {
        category_id: POWER.category_id,
        month: "2026-01",
        field: "consumption",
        old: "288.0000",
        new: "300.0000",
        replaces_typed: true,
      },
      {
        category_id: POWER.category_id,
        month: "2026-01",
        field: "paid",
        old: null,
        new: "61.2000",
        replaces_typed: false,
      },
      {
        category_id: POWER.category_id,
        month: "2026-02",
        field: "consumption",
        old: "250.0000",
        new: "260.0000",
        replaces_typed: false,
      },
    ],
  });
  server.use(
    http.get("/api/v1/expenses/year", () => {
      const y = expensesYear();
      y.months[0] = { ...y.months[0]!, source: "live" };
      return HttpResponse.json(y);
    }),
  );
  const { user } = renderDialog();
  await upload(user);
  await user.click(screen.getByRole("button", { name: "Next" }));
  await choosePowerSheet(user);
  await user.click(screen.getByRole("button", { name: "Next" }));

  const review = await screen.findByRole("table", { name: "⚡ Power" });
  // Where the figures come from, before anything is written.
  expect(screen.getByText("From “Power”")).toBeInTheDocument();
  // The dry run sent only cells with values, and wrote nothing.
  expect(commits[0]).toEqual({
    file_name: "2026.xlsx",
    year: 2026,
    dry_run: true,
    sheets: [
      {
        sheet: "Power",
        category_id: POWER.category_id,
        consumption: { "1": "300.0000", "2": "260.0000" },
        paid: { "1": "61.2000", "2": "55.0000" },
      },
    ],
  });
  const rows = within(review).getAllByRole("row").slice(1);
  expect(rows.map((r) => within(r).getByRole("rowheader").textContent)).toEqual(
    ["Jan 2026", "Feb 2026"],
  );
  expect(rows[0]).toHaveTextContent("300 kWh");
  expect(within(rows[0]!).getByText("Typed")).toBeInTheDocument();
  expect(rows[0]).toHaveTextContent("replaces your 288");
  expect(rows[0]).toHaveTextContent("€61.20");
  expect(within(rows[0]!).getByText("In Expenses")).toBeInTheDocument();
  expect(rows[1]).toHaveTextContent("260 kWh");
  expect(rows[1]).toHaveTextContent("replaces 250");
  expect(within(rows[1]!).queryByText("Typed")).not.toBeInTheDocument();
  expect(
    screen.getByText("Replaces 1 reading you typed: Power Jan"),
  ).toBeInTheDocument();
  expect(
    screen.getByText(
      // One month: singular.
      "Jan is in Expenses: its amount shows, the sheet's is kept aside.",
    ),
  ).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Import" })).toBeEnabled();
});

test("Import sends exactly what Review showed, even when the utilities change in between", async () => {
  const change: Change = {
    category_id: POWER.category_id,
    month: "2026-01",
    field: "consumption",
    old: null,
    new: "300.0000",
    replaces_typed: false,
  };
  const { commits } = serve({ preview: ONE_SHEET, changes: [change] });
  const onDone = vi.fn();
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(
    <TestProviders queryClient={queryClient}>
      <ImportDialog onClose={vi.fn()} onDone={onDone} />
    </TestProviders>,
  );
  const user = userEvent.setup();
  await upload(user);
  await user.click(screen.getByRole("button", { name: "Next" }));
  await choosePowerSheet(user);
  await user.click(screen.getByRole("button", { name: "Next" }));
  await screen.findByRole("table", { name: "⚡ Power" });
  const reviewed = commits[0]!;
  expect(reviewed).toMatchObject({ dry_run: true });

  // Between Review and Import, Power loses its unit elsewhere and the list refetches:
  // rebuilt from it now, the body would drop Power's readings.
  let refetched = false;
  server.use(
    http.get("/api/v1/utilities", () => {
      refetched = true;
      return HttpResponse.json(
        utilitiesFixture({
          utilities: [{ ...POWER, unit: null }, WATER],
        }),
      );
    }),
  );
  await act(() => queryClient.invalidateQueries());
  await waitFor(() => expect(refetched).toBe(true));

  await user.click(screen.getByRole("button", { name: "Import" }));
  await waitFor(() => expect(onDone).toHaveBeenCalled());
  expect(commits).toHaveLength(2);
  expect(commits[1]).toEqual({ ...reviewed, dry_run: false });
  expect(commits[1]).toMatchObject({
    sheets: [{ consumption: { "1": "300.0000", "2": "260.0000" } }],
  });
});

test("the note on months in Expenses names several months in the plural", () => {
  const paid = (month: string) => ({
    category_id: POWER.category_id,
    month,
    field: "paid" as const,
    old: null,
    new: "55.0000",
    replaces_typed: false,
  });
  render(
    <TestProviders>
      <ReviewStep
        review={{
          year: 2026,
          written: 3,
          changes: [paid("2026-01"), paid("2026-02"), paid("2026-04")],
        }}
        utilities={[POWER, WATER]}
        order={[POWER.category_id]}
        covered={new Set(["2026-01", "2026-02", "2026-04"])}
        currency="EUR"
      />
    </TestProviders>,
  );
  expect(
    screen.getByText(
      / are in Expenses: its amounts show, the sheet's are kept aside\.$/,
    ),
  ).toHaveTextContent(/^Jan.*Apr are in Expenses/);
});

test('"Nothing new in this file" disables Import', async () => {
  serve({ preview: ONE_SHEET, changes: [] });
  const { user } = renderDialog();
  await upload(user);
  await user.click(screen.getByRole("button", { name: "Next" }));
  await choosePowerSheet(user);
  await user.click(screen.getByRole("button", { name: "Next" }));
  expect(
    await screen.findByText("Nothing new in this file"),
  ).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Import" })).toBeDisabled();
  expect(screen.queryByRole("table")).not.toBeInTheDocument();
});

test('Esc after a file is read asks "Leave the import?"', async () => {
  serve();
  const { user, onClose } = renderDialog();
  const escape = () => {
    const cancel = new Event("cancel", { cancelable: true });
    screen
      .getByRole("dialog", { name: "Import a spreadsheet" })
      .dispatchEvent(cancel);
    return cancel;
  };
  await upload(user);
  expect(escape().defaultPrevented).toBe(true);
  const leave = await screen.findByRole("dialog", {
    name: "Leave the import?",
  });
  expect(within(leave).getByText("What you chose here is lost.")).toBeVisible();
  expect(onClose).not.toHaveBeenCalled();
  await user.click(within(leave).getByRole("button", { name: "Leave" }));
  expect(onClose).toHaveBeenCalled();
});

test("Esc before a file is read closes at once", async () => {
  serve();
  const { onClose } = renderDialog();
  screen
    .getByRole("dialog", { name: "Import a spreadsheet" })
    .dispatchEvent(new Event("cancel", { cancelable: true }));
  expect(onClose).toHaveBeenCalled();
  expect(
    screen.queryByRole("dialog", { name: "Leave the import?" }),
  ).not.toBeInTheDocument();
});

test("Import closes, toasts, and moves the page to the imported year and utility", async () => {
  const at = (y: number) =>
    utilitiesFixture({
      year: y,
      years: [2025, 2026],
      utilities: [
        utilityFixture({ months: yearMonths(y) }),
        { ...WATER, months: yearMonths(y) },
      ],
    });
  const { commits } = serve({
    preview: ONE_SHEET,
    utilities: { 2025: at(2025), 2026: at(2026) },
    changes: [
      {
        category_id: POWER.category_id,
        month: "2025-01",
        field: "consumption",
        old: null,
        new: "300.0000",
        replaces_typed: false,
      },
      {
        category_id: POWER.category_id,
        month: "2025-02",
        field: "paid",
        old: null,
        new: "55.0000",
        replaces_typed: false,
      },
    ],
  });
  // Before the import the household has nothing in 2025: only 2026 is listed.
  const imported = () => commits.some((c) => c.dry_run === false);
  server.use(
    http.get("/api/v1/utilities", ({ request }) => {
      const y = Number(new URL(request.url).searchParams.get("year"));
      return HttpResponse.json({
        ...at(y),
        years: imported() ? [2025, 2026] : [2026],
      });
    }),
  );
  const rootRoute = createRootRoute({
    component: () => (
      <TestProviders>
        <UtilitiesPage />
      </TestProviders>
    ),
  });
  const page = createRoute({
    getParentRoute: () => rootRoute,
    path: "/utilities/{-$tab}",
    validateSearch: validateUtilitiesSearch,
  });
  const history = createMemoryHistory({
    initialEntries: [`/utilities/${WATER_ID}?year=2026`],
  });
  render(
    <RouterProvider
      router={createRouter({
        routeTree: rootRoute.addChildren([page]),
        history,
      })}
    />,
  );
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: "Import" }));
  await user.click(screen.getByRole("radio", { name: "2025" }));
  await upload(user, "2025.xlsx");
  await user.click(screen.getByRole("button", { name: "Next" }));
  await choosePowerSheet(user);
  await user.click(screen.getByRole("button", { name: "Next" }));
  await screen.findByRole("table", { name: "⚡ Power" });
  const dialog = screen.getByRole("dialog", { name: "Import a spreadsheet" });
  await user.click(within(dialog).getByRole("button", { name: "Import" }));

  await waitFor(() =>
    expect(
      screen.queryByRole("dialog", { name: "Import a spreadsheet" }),
    ).not.toBeInTheDocument(),
  );
  expect(commits.at(-1)).toMatchObject({ year: 2025, dry_run: false });
  expect(
    await screen.findByText("Imported 2 months for 1 utility from 2025.xlsx"),
  ).toBeInTheDocument();
  // Water wasn't imported: the page moves to Power, in 2025.
  await waitFor(() => {
    expect(history.location.pathname).toBe(`/utilities/${POWER.category_id}`);
    expect(history.location.search).toContain("year=2025");
  });
  expect(
    await screen.findByRole("table", { name: "By month, 2025" }),
  ).toBeInTheDocument();
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Import" })).toHaveFocus(),
  );
});

/** Power with no unit until a PATCH gives it one; the PATCH bodies, in order. */
function serveUnitless(answer?: () => Response) {
  let unit: string | null = null;
  const patches: unknown[] = [];
  server.use(
    http.get("/api/v1/utilities", () =>
      HttpResponse.json(
        utilitiesFixture({ utilities: [{ ...POWER, unit }, WATER] }),
      ),
    ),
    http.patch("/api/v1/categories/:id", async ({ request }) => {
      const body = (await request.json()) as { unit: string };
      patches.push(body);
      if (answer) return answer();
      unit = body.unit;
      return HttpResponse.json({ id: POWER.category_id, unit });
    }),
  );
  return patches;
}

test("a utility with no unit takes one in the import, keeping the setup", async () => {
  serve();
  const patches = serveUnitless();
  const { user } = renderDialog();
  await upload(user);
  await user.click(screen.getByRole("button", { name: "Next" }));
  await choosePowerSheet(user);

  const power = group("⚡ Power");
  expect(
    within(power).getByText(
      "Power has no unit, so its Used row can't come in. Add one here, or set that row to —.",
    ),
  ).toBeInTheDocument();
  // No way out of the dialog: the unit is typed here.
  expect(within(power).queryByRole("link")).not.toBeInTheDocument();
  const field = within(power).getByRole("textbox", { name: "Unit for Power" });
  const save = within(power).getByRole("button", { name: "Save unit" });
  expect(save).toBeDisabled();
  await user.type(field, "  ");
  expect(save).toBeDisabled();

  await user.type(field, "kWh {Enter}");
  await waitFor(() => expect(patches).toEqual([{ unit: "kWh" }]));
  await waitFor(() =>
    expect(
      within(power).queryByRole("textbox", { name: "Unit for Power" }),
    ).not.toBeInTheDocument(),
  );
  // Back where the person was working, with every choice as it was.
  const usedRow = screen.getByRole("combobox", { name: "Use row kWh as" });
  expect(usedRow).toHaveFocus();
  expect(usedRow).toHaveValue("used");
  expect(screen.getByRole("combobox", { name: "Use row Bill as" })).toHaveValue(
    "paid",
  );
  expect(sheetSelect("💧 Water")).toHaveValue(":none");
  expect(
    screen.getByText(
      "Unit saved for Power: kWh. Its Used row can now come in.",
    ),
  ).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Next" })).toBeEnabled();
});

test("a unit the server refuses says so in place and keeps what was typed", async () => {
  serve();
  serveUnitless(() => problem(422, "unprocessable", "That unit is too long"));
  const { user } = renderDialog();
  await upload(user);
  await user.click(screen.getByRole("button", { name: "Next" }));
  await choosePowerSheet(user);

  const power = group("⚡ Power");
  const field = within(power).getByRole("textbox", { name: "Unit for Power" });
  await user.type(field, "kWh");
  await user.click(within(power).getByRole("button", { name: "Save unit" }));
  expect(await within(power).findByRole("alert")).toHaveTextContent(
    "That unit is too long",
  );
  expect(field).toHaveValue("kWh");
  expect(field).toHaveFocus();
});

test("each utility's table on Review has the same columns, so figures line up", () => {
  const change = (category_id: string, field: "consumption" | "paid") => ({
    category_id,
    month: "2026-01",
    field,
    old: null,
    new: "12.0000",
    replaces_typed: false,
  });
  render(
    <TestProviders>
      <ReviewStep
        review={{
          year: 2026,
          written: 3,
          changes: [
            change(POWER.category_id, "consumption"),
            change(POWER.category_id, "paid"),
            change(WATER.category_id, "paid"),
          ],
        }}
        utilities={[POWER, WATER]}
        order={[POWER.category_id, WATER.category_id]}
        covered={new Set()}
        currency="EUR"
      />
    </TestProviders>,
  );
  // jsdom has no layout: what it can hold is that every table is fixed-layout with the same
  // column widths, Used's column kept even where it is empty, so Paid ends at one edge.
  const widths = screen
    .getAllByRole("table")
    .map((table) => [
      table.className.includes("table-fixed"),
      ...[...table.querySelectorAll("col")].map((c) => c.className),
    ]);
  expect(widths).toHaveLength(2);
  expect(widths[0]![0]).toBe(true);
  expect(widths[0]!.length).toBeGreaterThan(2);
  expect(widths[1]).toEqual(widths[0]);
});
