import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { server } from "@/test/server";
import { year } from "../fixtures";
import { renderExpenses } from "../testing";

const line = (label: string, o: Record<string, unknown> = {}) => ({
  label,
  values: {},
  texts: { "0": label },
  formula_cells: [],
  unreadable_cells: [],
  suggested_category_id: null,
  ...o,
});

// A sheet as the server sends it: as written, with no month guessed.
const preview = {
  kind: "csv",
  delimiter: ";",
  decimal_separator: ",",
  sheets: [
    {
      name: "CSV",
      orientation: "columns",
      warnings: [],
      headers: [
        { index: 0, text: "A" },
        { index: 1, text: "B" },
        { index: 2, text: "C" },
      ],
      lines: [
        line("Category", {
          texts: { "0": "Category", "1": "Jan", "2": "Fev" },
        }),
        line("Food", {
          values: { "1": "100.00", "2": "110.00" },
          suggested_category_id: "c-food",
        }),
      ],
    },
  ],
};

type User = {
  selectOptions: (el: Element, v: string) => Promise<unknown>;
  click: (el: Element) => Promise<unknown>;
};

/** Every column of amounts still waiting is given the next month, January first. */
async function placeMonths(user: User) {
  const unset = screen
    .getAllByRole("combobox", { name: /^Month for column/ })
    .filter((s) => (s as HTMLSelectElement).value === "");
  for (const [i, select] of unset.entries())
    await user.selectOptions(select, String(i + 1));
}

/**
 * jsdom's FormData/File are not the ones undici serialises: a jsdom File goes out as an
 * empty "blob" part. The component is right; the test swaps in Node's native classes so the
 * mock server receives a real multipart upload.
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

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test("upload, check, match, choose months and import", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 9, 2) });
  const NodeFile = await installNodeMultipart();
  let uploaded: FormData | undefined;
  let committed: unknown;
  server.use(
    http.post("/api/v1/expenses/import/preview", async ({ request }) => {
      uploaded = await request.formData();
      return HttpResponse.json(preview);
    }),
    http.post("/api/v1/expenses/import", async ({ request }) => {
      committed = await request.json();
      return HttpResponse.json(
        { year: 2026, months: [1, 2], deleted: 0 },
        { status: 201 },
      );
    }),
  );
  const { user } = renderExpenses("/expenses/import?month=2026-09");
  await user.click(await screen.findByRole("button", { name: "Start import" }));
  await user.upload(
    screen.getByLabelText("Spreadsheet (.xlsx or .csv)"),
    new NodeFile(["x"], "2026.csv", { type: "text/csv" }),
  );
  await waitFor(() =>
    expect((uploaded?.get("file") as File | undefined)?.name).toBe("2026.csv"),
  );
  await user.click(screen.getByRole("button", { name: "Next" }));
  expect(
    await screen.findByRole("radio", {
      name: "Months go across (one per column)",
    }),
  ).toBeChecked();
  // The person says which column is which month: one, then the rest in order.
  await user.selectOptions(
    screen.getByRole("combobox", { name: "Month for column B" }),
    "1",
  );
  await user.click(screen.getByRole("button", { name: "Fill C as Feb" }));
  expect(
    screen.getByRole("combobox", { name: "Month for column C" }),
  ).toHaveValue("2");
  await user.click(screen.getByRole("button", { name: "Next" }));
  expect(
    screen.getByRole("combobox", { name: "Category for Food" }),
  ).toHaveValue("c-food");
  await user.click(screen.getByRole("button", { name: "Next" }));
  const months = screen.getByRole("group", { name: "Months to import" });
  expect(
    within(months).getByRole("checkbox", { name: /January/ }),
  ).toBeChecked();
  expect(
    within(months).getByRole("checkbox", { name: /February/ }),
  ).toBeChecked();
  expect(
    within(months).getByRole("checkbox", { name: /March/ }),
  ).not.toBeChecked();
  const buttons = screen
    .getAllByRole("button")
    .filter((b) => ["Back", "Import"].includes(b.textContent ?? ""));
  expect(buttons.map((b) => b.textContent)).toEqual(["Back", "Import"]);
  await user.click(screen.getByRole("button", { name: "Import" }));
  await waitFor(() =>
    expect(committed).toMatchObject({
      file_name: "2026.csv",
      year: 2026,
      months: [1, 2],
      lines: [{ sheet: "CSV", label: "Food", category_id: "c-food" }],
    }),
  );
});

test("an unreadable file stays on the upload step with the server's message", async () => {
  server.use(
    http.post("/api/v1/expenses/import/preview", () =>
      HttpResponse.json(
        {
          type: "https://finpanel.dev/problems/unprocessable",
          title: "Unprocessable",
          status: 422,
          detail:
            "Couldn't read this file — save it as .xlsx or .csv and try again",
        },
        { status: 422 },
      ),
    ),
  );
  const NodeFile = await installNodeMultipart();
  const { user } = renderExpenses("/expenses/import?month=2026-09");
  await user.click(await screen.findByRole("button", { name: "Start import" }));
  await user.upload(
    screen.getByLabelText("Spreadsheet (.xlsx or .csv)"),
    new NodeFile(["x"], "bad.xlsx"),
  );
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Couldn't read this file",
  );
  expect(screen.getByRole("button", { name: "Next" })).toBeDisabled();
});

test("a month with bank transactions warns, and importing it says what it deletes", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 9, 2) });
  const NodeFile = await installNodeMultipart();
  const months = year().months.map((m, i) =>
    i === 1 ? { ...m, source: "live" as const, transaction_count: 42 } : m,
  );
  let committed: { months?: number[] } | undefined;
  server.use(
    http.get("/api/v1/expenses/year", () =>
      HttpResponse.json(year({ months })),
    ),
    http.post("/api/v1/expenses/import/preview", () =>
      HttpResponse.json(preview),
    ),
    http.post("/api/v1/expenses/import", async ({ request }) => {
      committed = (await request.json()) as { months: number[] };
      return HttpResponse.json(
        { year: 2026, months: [1, 2], deleted: 42 },
        { status: 201 },
      );
    }),
  );
  const { user } = renderExpenses("/expenses/import?month=2026-09");
  await user.click(await screen.findByRole("button", { name: "Start import" }));
  await user.upload(
    screen.getByLabelText("Spreadsheet (.xlsx or .csv)"),
    new NodeFile(["x"], "2026.csv", { type: "text/csv" }),
  );
  await user.click(await screen.findByRole("button", { name: "Next" }));
  await placeMonths(user);
  for (let i = 0; i < 2; i++)
    await user.click(await screen.findByRole("button", { name: "Next" }));
  const feb = screen.getByRole("checkbox", { name: /February/ });
  // A month with transactions starts unticked, and says what importing it would do.
  expect(feb).not.toBeChecked();
  expect(feb).toHaveAccessibleDescription(
    "42 transactions — deleted if you import this month",
  );
  expect(screen.getByRole("button", { name: "Import" })).toBeInTheDocument();
  await user.click(feb);
  expect(
    screen.getByText(
      "Importing deletes 42 transactions from February. The imported totals replace them, and bank sync skips these months from now on. This can't be undone.",
    ),
  ).toBeInTheDocument();
  const go = screen.getByRole("button", {
    name: "Import and delete 42 transactions",
  });
  expect(go.className).toContain("bg-danger");
  await user.click(go);
  await waitFor(() => expect(committed?.months).toEqual([1, 2]));
  expect(
    await screen.findByText(
      "Imported 2 months from 2026.csv. Deleted 42 transactions.",
    ),
  ).toBeInTheDocument();
});

test("the Import tab is one card: what it does, and a button to start", async () => {
  const { user } = renderExpenses("/expenses/import?month=2026-09");
  expect(
    await screen.findByRole("heading", { name: "Import a spreadsheet" }),
  ).toBeInTheDocument();
  expect(screen.queryByText("No imports yet")).not.toBeInTheDocument();
  // An import deletes every entry in its months, the ones added by hand too: say both.
  expect(
    screen.getByText(
      "Load a year of monthly totals per category from a spreadsheet. Any month you import replaces the bank transactions and the entries added by hand stored for it.",
    ),
  ).toBeInTheDocument();
  const start = screen.getByRole("button", { name: "Start import" });
  await user.click(start);
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  // Closing the wizard puts focus back where it started.
  expect(screen.getByRole("button", { name: "Start import" })).toHaveFocus();
});
test("a column's month can be changed, and Skip leaves it out", async () => {
  const { user } = await reachStep(preview, 1);
  const pick = () =>
    screen.getByRole("combobox", { name: "Month for column C" });
  // Until a month (or Skip) is chosen for every column of amounts, the step holds.
  expect(pick()).toHaveValue("");
  expect(
    screen.getByText("Choose a month for 2 columns, or Skip them."),
  ).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Next" })).toBeDisabled();
  await user.selectOptions(
    screen.getByRole("combobox", { name: "Month for column B" }),
    "1",
  );
  await user.selectOptions(pick(), "3");
  await user.selectOptions(pick(), "4");
  expect(pick()).toHaveValue("4");
  await user.click(screen.getByRole("button", { name: "Next" }));
  await user.click(screen.getByRole("button", { name: "Next" }));
  expect(screen.getByRole("checkbox", { name: /April/ })).toBeChecked();
  expect(screen.getByRole("checkbox", { name: /March/ })).not.toBeChecked();
  await user.click(screen.getByRole("button", { name: "Back" }));
  await user.click(screen.getByRole("button", { name: "Back" }));
  await user.selectOptions(pick(), "skip");
  expect(pick()).toHaveValue("skip");
  await user.click(screen.getByRole("button", { name: "Next" }));
  await user.click(screen.getByRole("button", { name: "Next" }));
  expect(screen.getByRole("checkbox", { name: /April/ })).not.toBeChecked();
});

async function reachStep(
  data: Record<string, unknown>,
  steps: number,
  locale = "en-GB",
) {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 9, 2) });
  const NodeFile = await installNodeMultipart();
  server.use(
    http.get("/api/v1/household", () =>
      HttpResponse.json({
        id: "h",
        name: "H",
        base_currency: "EUR",
        locale,
        number_format: "auto",
        setup_completed: true,
        setup_progress: {},
      }),
    ),
    http.post("/api/v1/expenses/import/preview", () => HttpResponse.json(data)),
  );
  const { user } = renderExpenses("/expenses/import?month=2026-09");
  await user.click(await screen.findByRole("button", { name: "Start import" }));
  const input = screen.getByLabelText("Spreadsheet (.xlsx or .csv)");
  await user.upload(
    input,
    new NodeFile(["x"], "2026.csv", { type: "text/csv" }),
  );
  for (let i = 0; i < steps; i++) {
    // Passing the grid takes a month for every column of amounts.
    if (i === 1) await placeMonths(user);
    await user.click(await screen.findByRole("button", { name: "Next" }));
  }
  return { user, input };
}

test("the file input carries the styled file button classes", async () => {
  const { input } = await reachStep(preview, 0);
  expect(input).toHaveAttribute("accept", ".xlsx,.csv");
  expect(input.className).toContain("file:rounded-md");
  expect(input.className).toContain("file:bg-surface");
});

test("the grid shows the sheet as written: figures in the household format, text as typed", async () => {
  await reachStep(preview, 1, "pt-PT");
  expect(await screen.findByText("100,00")).toBeInTheDocument();
  // The row of month names is shown, and left out, like any row without figures.
  expect(screen.getByText("Fev")).toBeInTheDocument();
  expect(
    screen.getByRole("checkbox", { name: "Import Category" }),
  ).not.toBeChecked();
  // A column of labels holds no amounts: it is a Skip from the start.
  expect(
    screen.getByRole("combobox", { name: "Month for column A" }),
  ).toHaveValue("skip");
});

test("match step is a table: label, total, category select", async () => {
  await reachStep(preview, 2);
  const row = screen.getByRole("row", { name: /Food/ });
  const cells = Array.from(row.children) as HTMLElement[];
  expect(cells).toHaveLength(3);
  expect(cells[0]).toHaveTextContent("Food");
  expect(cells[1]).toHaveTextContent("210.00");
  expect(
    within(cells[2]!).getByRole("combobox", { name: "Category for Food" }),
  ).toBeInTheDocument();
});

test("months step splits spending from income by category kind", async () => {
  const mixed = {
    ...preview,
    sheets: [
      {
        ...preview.sheets[0],
        headers: [
          { index: 0, text: "A" },
          { index: 1, text: "B" },
        ],
        lines: [
          line("Food", {
            values: { "1": "1510.00" },
            suggested_category_id: "c-food",
          }),
          line("Pay", {
            values: { "1": "2950.00" },
            suggested_category_id: "c-salary",
          }),
        ],
      },
    ],
  };
  await reachStep(mixed, 3, "pt-PT");
  const label = (
    await screen.findByRole("checkbox", { name: /January/ })
  ).closest("label");
  await waitFor(() =>
    expect(label?.textContent).toMatch(/1510,00.*spent · .*2950,00.*income/s),
  );
});

test("two columns given the same month hold the step until one is changed", async () => {
  const { user } = await reachStep(preview, 1);
  await user.selectOptions(
    screen.getByRole("combobox", { name: "Month for column B" }),
    "1",
  );
  await user.selectOptions(
    screen.getByRole("combobox", { name: "Month for column C" }),
    "1",
  );
  expect(
    await screen.findByText(/more than one column is set to Jan/),
  ).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Next" })).toBeDisabled();
  await user.selectOptions(
    screen.getByRole("combobox", { name: "Month for column C" }),
    "2",
  );
  expect(screen.getByRole("button", { name: "Next" })).toBeEnabled();
});

test("rows with figures start ticked, a totals row is unticked by hand, and the summary counts both", async () => {
  const hs = {
    ...preview,
    sheets: [
      {
        ...preview.sheets[0],
        headers: ["A", "B", "C", "D", "E"].map((text, index) => ({
          index,
          text,
        })),
        lines: [
          line("Category", {
            texts: { "0": "Category", "1": "Jan", "2": "Fev", "3": "Sum" },
          }),
          line("Rent", {
            values: { "1": "500.00", "2": "500.00", "3": "1000.00" },
          }),
          line("Total", {
            values: { "1": "500.00", "2": "500.00", "3": "1000.00" },
          }),
        ],
      },
    ],
  };
  const { user } = await reachStep(hs, 1);
  const total = await screen.findByRole("checkbox", { name: "Import Total" });
  expect(total).toBeChecked();
  expect(screen.getByRole("checkbox", { name: "Import Rent" })).toBeChecked();
  // An empty column is not shown at all.
  expect(
    screen.queryByRole("combobox", { name: "Month for column E" }),
  ).not.toBeInTheDocument();
  await user.selectOptions(
    screen.getByRole("combobox", { name: "Month for column B" }),
    "1",
  );
  // The fill takes the columns that follow, D (a total, as it happens) included: its name is
  // on the button, so the person can see that and Skip it.
  await user.click(screen.getByRole("button", { name: "Fill C–D as Feb–Mar" }));
  await user.selectOptions(
    screen.getByRole("combobox", { name: "Month for column D" }),
    "skip",
  );
  await user.click(total);
  expect(
    screen.getByText("1 of 3 rows · 2 months will be imported"),
  ).toBeInTheDocument();
  await user.click(screen.getByRole("checkbox", { name: "Import all rows" }));
  expect(screen.getByText(/^3 of 3 rows/)).toBeInTheDocument();
  // Three-letter months in the column's choices.
  expect(
    within(
      screen.getByRole("combobox", { name: "Month for column C" }),
    ).getByRole("option", { name: "Feb" }),
  ).toBeInTheDocument();
});

const twoSheets = {
  ...preview,
  sheets: [
    {
      ...preview.sheets[0],
      name: "One",
      lines: [
        line("Food", { values: { "1": "100.00" } }),
        line("Rent", { values: { "1": "500.00" } }),
        line("Total", { values: { "1": "600.00" } }),
      ],
    },
    {
      ...preview.sheets[0],
      name: "Two",
      lines: [line("Gas", { values: { "1": "30.00" } })],
    },
  ],
};

async function monthsThenUntick(user: User, labels: Record<string, boolean>) {
  await user.selectOptions(
    screen.getAllByRole("combobox", { name: "Month for column B" })[0]!,
    "1",
  );
  for (const el of screen.getAllByRole("combobox", {
    name: /^Month for column (B|C)$/,
  }))
    if ((el as HTMLSelectElement).value === "")
      await user.selectOptions(el, "skip");
  for (const [name, on] of Object.entries(labels)) {
    const box = screen.getByRole("checkbox", { name: `Import ${name}` });
    if ((box as HTMLInputElement).checked !== on) await user.click(box);
  }
}

test("step 3 lists only the rows ticked in step 2", async () => {
  const { user } = await reachStep(preview, 1);
  await placeMonths(user);
  await user.click(screen.getByRole("checkbox", { name: "Import Food" }));
  await user.click(screen.getByRole("checkbox", { name: "Import Category" }));
  await user.click(screen.getByRole("button", { name: "Next" }));
  expect(
    screen.getByRole("combobox", { name: "Category for Category" }),
  ).toBeInTheDocument();
  expect(
    screen.queryByRole("combobox", { name: "Category for Food" }),
  ).not.toBeInTheDocument();
  expect(
    screen.getByText("Rows you unticked in the last step are not listed."),
  ).toBeInTheDocument();
});

test("a row stays listed in step 3 after Skip is chosen there, and is unticked back in step 2", async () => {
  const { user } = await reachStep(preview, 2);
  const pick = () =>
    screen.getByRole("combobox", { name: "Category for Food" });
  await user.selectOptions(pick(), "skip");
  expect(pick()).toHaveValue("skip");
  await user.click(screen.getByRole("button", { name: "Back" }));
  expect(
    screen.getByRole("checkbox", { name: "Import Food" }),
  ).not.toBeChecked();
});

test("a sheet with no ticked rows is left out of step 3", async () => {
  const { user } = await reachStep(twoSheets, 1);
  await monthsThenUntick(user, { Gas: false });
  await user.click(screen.getByRole("button", { name: "Next" }));
  expect(screen.getByRole("heading", { name: "One" })).toBeInTheDocument();
  expect(
    screen.queryByRole("heading", { name: "Two" }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole("combobox", { name: "Category for Gas" }),
  ).not.toBeInTheDocument();
});

test("with no row ticked, step 2 warns and holds Next", async () => {
  const { user } = await reachStep(preview, 1);
  await placeMonths(user);
  expect(screen.getByRole("button", { name: "Next" })).toBeEnabled();
  expect(screen.queryByText(/No row is ticked/)).not.toBeInTheDocument();
  await user.click(screen.getByRole("checkbox", { name: "Import Food" }));
  expect(
    screen.getByText("No row is ticked. Tick at least one row to continue."),
  ).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Next" })).toBeDisabled();
  await user.click(screen.getByRole("checkbox", { name: "Import Food" }));
  expect(screen.getByRole("button", { name: "Next" })).toBeEnabled();
});

const FILE_LABEL = "Spreadsheet (.xlsx or .csv)";
const fileInput = () => screen.getByLabelText(FILE_LABEL) as HTMLInputElement;

async function openUpload() {
  const NodeFile = await installNodeMultipart();
  const { user } = renderExpenses("/expenses/import?month=2026-09");
  await user.click(await screen.findByRole("button", { name: "Start import" }));
  return { user, NodeFile };
}

test("a file over 5 MB is refused before uploading, with its size and what to do", async () => {
  let called = false;
  server.use(
    http.post("/api/v1/expenses/import/preview", () => {
      called = true;
      return HttpResponse.json(preview);
    }),
  );
  const { user, NodeFile } = await openUpload();
  const big = new NodeFile([new Uint8Array(6 * 1024 * 1024)], "2025.xlsx");
  await user.upload(fileInput(), big);
  const first = await screen.findByRole("alert");
  expect(first).toHaveTextContent(
    "The file is 6 MB, and the import takes files up to 5 MB",
  );
  expect(called).toBe(false);
  // A fresh input: choosing the (fixed) file again fires a change.
  expect(fileInput().files).toHaveLength(0);
  expect(fileInput()).toHaveFocus();
  // The same file again: the refusal is a new live region, so it is announced again.
  await user.upload(fileInput(), big);
  const second = await screen.findByRole("alert");
  expect(second).not.toBe(first);
  expect(second).toHaveTextContent("The file is 6 MB");
  expect(called).toBe(false);
});

test("a server's own 413 says its limit is lower than the import's", async () => {
  server.use(
    http.post(
      "/api/v1/expenses/import/preview",
      () =>
        // As over HTTP/2 behind a proxy: an HTML page and no reason phrase. A plain Response,
        // since MSW's HttpResponse fills an empty statusText with "Payload Too Large".
        new Response("<html><body>413 Request Entity Too Large</body></html>", {
          status: 413,
          headers: { "Content-Type": "text/html" },
        }),
    ),
  );
  const { user, NodeFile } = await openUpload();
  await user.upload(fileInput(), new NodeFile(["x"], "2025.xlsx"));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "The file is larger than an upload limit set in front of finpanel allows, although the import itself takes files up to 5 MB",
  );
  expect(fileInput().files).toHaveLength(0);
  await waitFor(() => expect(fileInput()).toHaveFocus());
});

test("an upload the browser could not finish says so, and the same file can be chosen again", async () => {
  let calls = 0;
  server.use(
    http.post("/api/v1/expenses/import/preview", () => {
      calls += 1;
      return calls === 1 ? HttpResponse.error() : HttpResponse.json(preview);
    }),
  );
  const { user, NodeFile } = await openUpload();
  const file = new NodeFile(["x"], "2025.csv", { type: "text/csv" });
  await user.upload(fileInput(), file);
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "The file didn't finish uploading",
  );
  expect(fileInput().files).toHaveLength(0);
  // Focus is back on the fresh input, which carries the reason with it.
  await waitFor(() => expect(fileInput()).toHaveFocus());
  expect(fileInput()).toHaveAccessibleDescription(/didn't finish uploading/);
  await user.upload(fileInput(), file);
  await waitFor(() => expect(calls).toBe(2));
  await waitFor(() =>
    expect(screen.queryByRole("alert")).not.toBeInTheDocument(),
  );
  expect(fileInput()).not.toHaveAccessibleDescription();
  expect(screen.getByRole("button", { name: "Next" })).toBeEnabled();
  // Coming back to the upload step later leaves focus where the person put it.
  await user.click(screen.getByRole("button", { name: "Next" }));
  await user.click(await screen.findByRole("button", { name: "Back" }));
  expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus();
});

test("after a failure is put right, a mouse Back to the upload step leaves focus alone", async () => {
  let calls = 0;
  server.use(
    http.post("/api/v1/expenses/import/preview", () => {
      calls += 1;
      return calls === 1 ? HttpResponse.error() : HttpResponse.json(preview);
    }),
  );
  const { user, NodeFile } = await openUpload();
  const file = new NodeFile(["x"], "2025.csv", { type: "text/csv" });
  await user.upload(fileInput(), file);
  await waitFor(() => expect(fileInput()).toHaveFocus());
  await user.upload(fileInput(), file);
  await waitFor(() => expect(calls).toBe(2));
  await user.click(screen.getByRole("button", { name: "Next" }));
  await screen.findByRole("combobox", { name: "Decimal separator" });
  // Safari and Firefox don't focus a button on click: focus is on the page. (jsdom's blur()
  // leaves it on Next, so park it on an element that then goes away.)
  const spot = document.createElement("div");
  spot.tabIndex = -1;
  document.body.append(spot);
  spot.focus();
  spot.remove();
  expect(document.activeElement).toBe(document.body);
  fireEvent.click(screen.getByRole("button", { name: "Back" }));
  await screen.findByLabelText(FILE_LABEL);
  expect(fileInput()).not.toHaveFocus();
  expect(document.activeElement).toBe(document.body);
});

test("an error with no body still shows a message with its HTTP status", async () => {
  server.use(
    http.post(
      "/api/v1/expenses/import/preview",
      // A plain Response keeps the empty reason phrase (MSW's HttpResponse would say "Bad Request").
      () => new Response(null, { status: 400 }),
    ),
  );
  const { user, NodeFile } = await openUpload();
  await user.upload(fileInput(), new NodeFile(["x"], "2025.xlsx"));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Something went wrong (HTTP 400)",
  );
});

test("a file that fails after a good one clears the good one's sheets and holds Next", async () => {
  const sheet = preview.sheets[0];
  const workbook = {
    ...preview,
    kind: "xlsx",
    sheets: [
      { ...sheet, name: "One" },
      { ...sheet, name: "Two" },
    ],
  };
  let calls = 0;
  server.use(
    http.post("/api/v1/expenses/import/preview", () => {
      calls += 1;
      return calls === 1
        ? HttpResponse.json(workbook)
        : HttpResponse.json(
            {
              type: "https://finpanel.dev/problems/unprocessable",
              title: "Unprocessable",
              status: 422,
              detail: "Couldn't read this file",
            },
            { status: 422 },
          );
    }),
  );
  const { user, NodeFile } = await openUpload();
  await user.upload(fileInput(), new NodeFile(["x"], "good.xlsx"));
  expect(
    await screen.findByRole("group", { name: "Sheets to include" }),
  ).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Next" })).toBeEnabled();
  await user.upload(fileInput(), new NodeFile(["y"], "bad.xlsx"));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Couldn't read this file",
  );
  expect(
    screen.queryByRole("group", { name: "Sheets to include" }),
  ).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Next" })).toBeDisabled();
});

test("a re-read that fails on Check the grid goes back to the upload step with the reason", async () => {
  const { user } = await reachStep(preview, 1);
  server.use(
    http.post("/api/v1/expenses/import/preview", () => HttpResponse.error()),
  );
  await user.selectOptions(
    screen.getByRole("combobox", { name: "Decimal separator" }),
    ".",
  );
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "The file didn't finish uploading",
  );
  expect(fileInput().files).toHaveLength(0);
  await waitFor(() => expect(fileInput()).toHaveFocus());
  expect(screen.getByRole("button", { name: "Next" })).toBeDisabled();
});

test("an orientation re-read the browser could not finish goes back to the upload step", async () => {
  const { user } = await reachStep(preview, 1);
  server.use(
    http.post("/api/v1/expenses/import/preview", () => HttpResponse.error()),
  );
  await user.click(
    screen.getByRole("radio", { name: "Months go down (one per row)" }),
  );
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "The file didn't finish uploading",
  );
  expect(fileInput().files).toHaveLength(0);
  await waitFor(() => expect(fileInput()).toHaveFocus());
  expect(screen.getByRole("button", { name: "Next" })).toBeDisabled();
});

test("an upload nginx stopped waiting for (408) reads as unfinished and goes back to the upload step", async () => {
  const { user } = await reachStep(preview, 1);
  server.use(
    http.post(
      "/api/v1/expenses/import/preview",
      () =>
        // nginx's client_body_timeout: its own HTML page, no problem body.
        new Response("<html><body>408 Request Time-out</body></html>", {
          status: 408,
          headers: { "Content-Type": "text/html" },
        }),
    ),
  );
  await user.click(
    screen.getByRole("radio", { name: "Months go down (one per row)" }),
  );
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "The file didn't finish uploading",
  );
  expect(fileInput().files).toHaveLength(0);
  await waitFor(() => expect(fileInput()).toHaveFocus());
  expect(screen.getByRole("button", { name: "Next" })).toBeDisabled();
});

test("an orientation re-read the server could not read stays on Check the grid", async () => {
  const { user } = await reachStep(preview, 1);
  server.use(
    http.post("/api/v1/expenses/import/preview", () =>
      HttpResponse.json(
        {
          type: "https://finpanel.dev/problems/unprocessable",
          title: "Unprocessable",
          status: 422,
          detail: "Couldn't read this sheet that way",
        },
        { status: 422 },
      ),
    ),
  );
  await user.click(
    screen.getByRole("radio", { name: "Months go down (one per row)" }),
  );
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Couldn't read this sheet that way",
  );
  expect(
    screen.getByRole("radio", { name: "Months go across (one per column)" }),
  ).toBeInTheDocument();
  expect(screen.queryByLabelText(FILE_LABEL)).not.toBeInTheDocument();
});
