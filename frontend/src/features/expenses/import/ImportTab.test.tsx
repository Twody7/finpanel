import { screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { server } from "@/test/server";
import { year } from "../fixtures";
import { renderExpenses } from "../testing";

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
        { index: 1, text: "Jan", month: 1 },
        { index: 2, text: "Fev", month: 2 },
      ],
      lines: [
        {
          label: "Food",
          values: { "1": "100.00", "2": "110.00" },
          formula_cells: [],
          unreadable_cells: [],
          suggested_category_id: "c-food",
          suggested_skip: false,
        },
      ],
    },
  ],
};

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
  for (let i = 0; i < 3; i++)
    await user.click(await screen.findByRole("button", { name: "Next" }));
  const feb = screen.getByRole("checkbox", { name: /February/ });
  // A month with transactions starts unticked, and says what importing it would do.
  expect(feb).not.toBeChecked();
  expect(feb).toHaveAccessibleDescription(
    "42 bank transactions — deleted if you import this month",
  );
  expect(screen.getByRole("button", { name: "Import" })).toBeInTheDocument();
  await user.click(feb);
  expect(
    screen.getByText(
      "Importing deletes 42 bank transactions from February. The imported totals replace them, and bank sync skips these months from now on. This can't be undone.",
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
      "Imported 2 months from 2026.csv. Deleted 42 bank transactions.",
    ),
  ).toBeInTheDocument();
});

test("the Import tab is one card: what it does, and a button to start", async () => {
  const { user } = renderExpenses("/expenses/import?month=2026-09");
  expect(
    await screen.findByRole("heading", { name: "Import a spreadsheet" }),
  ).toBeInTheDocument();
  expect(screen.queryByText("No imports yet")).not.toBeInTheDocument();
  const start = screen.getByRole("button", { name: "Start import" });
  await user.click(start);
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  // Closing the wizard puts focus back where it started.
  expect(screen.getByRole("button", { name: "Start import" })).toHaveFocus();
});
test("a month override can be changed and cleared", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 9, 2) });
  const NodeFile = await installNodeMultipart();
  const odd = {
    ...preview,
    sheets: [
      {
        ...preview.sheets[0],
        headers: [
          { index: 1, text: "Jan", month: 1 },
          { index: 2, text: "??", month: null },
        ],
        lines: [
          {
            ...preview.sheets[0]!.lines[0],
            values: { "1": "100.00", "2": "5.00" },
          },
        ],
      },
    ],
  };
  server.use(
    http.post("/api/v1/expenses/import/preview", () => HttpResponse.json(odd)),
  );
  const { user } = renderExpenses("/expenses/import?month=2026-09");
  await user.click(await screen.findByRole("button", { name: "Start import" }));
  await user.upload(
    screen.getByLabelText("Spreadsheet (.xlsx or .csv)"),
    new NodeFile(["x"], "2026.csv", { type: "text/csv" }),
  );
  await user.click(await screen.findByRole("button", { name: "Next" }));
  const pick = () =>
    screen.getByRole("combobox", { name: "Month for column 3" });
  // Until a month (or Skip) is chosen for it, the column holds the step.
  expect(pick()).toHaveValue("");
  expect(screen.getByRole("button", { name: "Next" })).toBeDisabled();
  await user.selectOptions(pick(), "3");
  expect(pick()).toHaveValue("3");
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
  for (let i = 0; i < steps; i++)
    await user.click(await screen.findByRole("button", { name: "Next" }));
  return { user, input };
}

test("the file input carries the styled file button classes", async () => {
  const { input } = await reachStep(preview, 0);
  expect(input).toHaveAttribute("accept", ".xlsx,.csv");
  expect(input.className).toContain("file:rounded-md");
  expect(input.className).toContain("file:bg-surface");
});

test("the grid shows figures in the household format and date headers as month and year", async () => {
  const iso = {
    ...preview,
    sheets: [
      {
        ...preview.sheets[0],
        headers: [{ index: 1, text: "2026-01-01", month: 1, year: 2026 }],
        lines: [{ ...preview.sheets[0]!.lines[0], values: { "1": "410.00" } }],
      },
    ],
  };
  await reachStep(iso, 1, "pt-PT");
  expect(await screen.findByText("410,00")).toBeInTheDocument();
  expect(screen.getByText("Jan 2026")).toBeInTheDocument();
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
        headers: [{ index: 1, text: "Jan", month: 1 }],
        lines: [
          { ...preview.sheets[0]!.lines[0], values: { "1": "1510.00" } },
          {
            ...preview.sheets[0]!.lines[0],
            label: "Pay",
            values: { "1": "2950.00" },
            suggested_category_id: "c-salary",
          },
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

test("headers are labelled from the detected month, with the year when readable", async () => {
  const hs = {
    ...preview,
    sheets: [
      {
        ...preview.sheets[0],
        headers: [
          { index: 1, text: "2026-01-01", month: 1, year: 2026 },
          { index: 2, text: "02/2026", month: 2, year: 2026 },
          { index: 3, text: "Mar", month: 3 },
        ],
        lines: [
          {
            ...preview.sheets[0]!.lines[0],
            values: { "1": "1.00", "2": "2.00", "3": "3.00" },
          },
        ],
      },
    ],
  };
  await reachStep(hs, 1);
  expect(await screen.findByText("Jan 2026")).toBeInTheDocument();
  expect(screen.getByText("Feb 2026")).toBeInTheDocument();
  expect(screen.getByText("Mar", { selector: "span" })).toBeInTheDocument();
});

test("headers of two years stay apart and the other year's one is flagged, not summed", async () => {
  const hs = {
    ...preview,
    sheets: [
      {
        ...preview.sheets[0],
        headers: [
          { index: 1, text: "Jan 2025", month: 1, year: 2025 },
          { index: 2, text: "Jan 2026", month: 1, year: 2026 },
        ],
        lines: [
          {
            ...preview.sheets[0]!.lines[0],
            values: { "1": "1.00", "2": "2.00" },
          },
        ],
      },
    ],
  };
  await reachStep(hs, 1);
  expect(await screen.findByText("Jan 2025")).toBeInTheDocument();
  expect(screen.getByText("Jan 2026")).toBeInTheDocument();
  expect(
    screen.getByText(
      /“Jan 2025” is from 2025, not 2026; it is ignored — choose 2025 as the import year to use it/,
    ),
  ).toBeInTheDocument();
});

test("the months step cannot go on while two headers share a month, and can once resolved", async () => {
  const hs = {
    ...preview,
    sheets: [
      {
        ...preview.sheets[0],
        headers: [
          { index: 1, text: "Jan 2025", month: 1, year: 2025 },
          { index: 2, text: "Jan", month: 1 },
          { index: 3, text: "Feb 2026", month: 2, year: 2026 },
          { index: 4, text: "Mar 2026", month: 3, year: 2026 },
        ],
        lines: [
          {
            ...preview.sheets[0]!.lines[0],
            values: { "1": "1.00", "2": "2.00", "3": "3.00", "4": "4.00" },
          },
        ],
      },
    ],
  };
  // The 2026 majority is preselected, so 2025's January stays out of the way.
  const { user } = await reachStep(hs, 3);
  const next = () => screen.getByRole("button", { name: "Import" });
  expect(next()).toBeEnabled();
  await user.selectOptions(screen.getByLabelText("Year"), "2025");
  expect(
    await screen.findByText(/more than one column is set to January/),
  ).toBeInTheDocument();
  expect(next()).toBeDisabled();
  await user.selectOptions(screen.getByLabelText("Year"), "2026");
  expect(next()).toBeEnabled();
});

test("rows are ticked to import, totals start unticked, and the summary counts both", async () => {
  const hs = {
    ...preview,
    sheets: [
      {
        ...preview.sheets[0],
        headers: [
          { index: 1, text: "Jan", month: 1 },
          { index: 2, text: "Fev", month: 2 },
          { index: 3, text: "Total", month: null, suggested_skip: true },
          { index: 4, text: "", month: null },
        ],
        lines: [
          {
            ...preview.sheets[0]!.lines[0],
            label: "Rent",
            values: { "1": "500.00", "2": "500.00", "3": "1000.00" },
          },
          {
            ...preview.sheets[0]!.lines[0],
            label: "Total",
            suggested_skip: true,
            values: { "1": "500.00", "2": "500.00", "3": "1000.00" },
          },
        ],
      },
    ],
  };
  const { user } = await reachStep(hs, 1);
  const rent = await screen.findByRole("checkbox", { name: "Import Rent" });
  expect(rent).toBeChecked();
  expect(
    screen.getByRole("checkbox", { name: "Import Total" }),
  ).not.toBeChecked();
  // A column headed Total starts as Skip; an empty column is not shown at all.
  expect(
    screen.getByRole("combobox", { name: "Month for column 4" }),
  ).toHaveValue("skip");
  expect(
    screen.queryByRole("combobox", { name: "Month for column 5" }),
  ).not.toBeInTheDocument();
  expect(
    screen.getByText("1 of 2 rows · 2 months will be imported"),
  ).toBeInTheDocument();
  await user.click(rent);
  expect(screen.getByText(/^0 of 2 rows/)).toBeInTheDocument();
  await user.click(screen.getByRole("checkbox", { name: "Import all rows" }));
  expect(screen.getByText(/^2 of 2 rows/)).toBeInTheDocument();
  // Three-letter months in the column's choices.
  expect(
    within(
      screen.getByRole("combobox", { name: "Month for column 2" }),
    ).getByRole("option", { name: "Feb" }),
  ).toBeInTheDocument();
});
