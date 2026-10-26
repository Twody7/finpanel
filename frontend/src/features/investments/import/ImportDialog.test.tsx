import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { delay } from "msw";
import { TestProviders } from "@/test/providers";
import { http, HttpResponse, problem, server } from "@/test/server";
import type { Listing } from "../api";
import { accountFixture, listingFixture } from "../fixtures";
import type { ImportCommit, ImportPreview, ImportResult } from "./api";
import { ImportDialog } from "./ImportDialog";

/**
 * jsdom's FormData/File/AbortController are not the ones undici sends: a jsdom File goes out
 * as an empty part, and a jsdom signal is refused. The component is right; the tests swap in
 * Node's own so the mock server receives a real multipart upload.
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
  vi.unstubAllGlobals();
});

const VUAA = listingFixture({
  kind: "etf",
  name: "Vanguard S&P 500",
  symbol: "VUAA",
  exchange: "GER",
  exchange_name: "Xetra",
  currency: "EUR",
  yahoo_symbol: "VUAA.DE",
});
const GOOG_A = listingFixture({
  kind: "stock",
  name: "Alphabet C",
  symbol: "GOOG",
  exchange: "NMS",
  exchange_name: "Nasdaq",
  currency: "USD",
  yahoo_symbol: "GOOG",
});
const GOOG_B = listingFixture({
  kind: "stock",
  name: "Alphabet C",
  symbol: "ABEC",
  exchange: "GER",
  exchange_name: "Xetra",
  currency: "EUR",
  yahoo_symbol: "ABEC.DE",
});

const lot = (
  position: string,
  id: string,
  over: Partial<ImportPreview["lots"][number]> = {},
): ImportPreview["lots"][number] => ({
  key: `${position}|${id}`,
  position_key: position,
  external_id: id,
  day: "2025-03-12",
  type: "buy",
  units: "3",
  price: "127.29",
  currency: null,
  fees: null,
  fees_currency: null,
  already: false,
  ...over,
});

/**
 * Three lines of an invented XTB statement: one matched for certain (with starting units:
 * the statement says 10, its lots 6), one with no match, one with two matches; and a CFD it
 * doesn't import.
 */
function previewFixture(over: Partial<ImportPreview> = {}): ImportPreview {
  return {
    broker: "xtb",
    account_currency: "EUR",
    cash: "980.10",
    cash_before: null,
    start_day: "2026-01-01",
    end_day: "2026-10-24",
    positions: [
      {
        key: "VUAA.DE",
        name: "Vanguard S&P 500",
        symbol: "VUAA.DE",
        isin: null,
        kind: "etf",
        units: "10",
        currency: null,
        candidates: [VUAA],
        selected: 0,
        certain: true,
        already_units: "0",
      },
      {
        key: "META.US",
        name: "Meta Platforms",
        symbol: "META.US",
        isin: null,
        kind: "stock",
        units: "5",
        currency: null,
        candidates: [],
        selected: null,
        certain: false,
        already_units: "0",
      },
      {
        key: "GOOGC.US",
        name: "Alphabet C",
        symbol: "GOOGC.US",
        isin: null,
        kind: "stock",
        units: "8",
        currency: null,
        candidates: [GOOG_A, GOOG_B],
        selected: null,
        certain: false,
        already_units: "0",
      },
    ],
    lots: [
      lot("VUAA.DE", "1001"),
      lot("VUAA.DE", "1002", { day: "2025-04-02", units: "3" }),
      lot("META.US", "2001", { units: "5", price: "500" }),
      lot("GOOGC.US", "3001", { units: "8", price: "150" }),
    ],
    reconciliation: [
      {
        key: "VUAA.DE",
        lots_units: "6",
        held_units: "0",
        statement_units: "10",
        gap: "4",
      },
      {
        key: "META.US",
        lots_units: "5",
        held_units: "0",
        statement_units: "5",
        gap: "0",
      },
      {
        key: "GOOGC.US",
        lots_units: "8",
        held_units: "0",
        statement_units: "8",
        gap: "0",
      },
    ],
    skipped: [{ name: "US500", reason: "CFD" }],
    ...over,
  };
}

function resultFixture(over: Partial<ImportResult> = {}): ImportResult {
  return {
    account_id: "a-new",
    holdings: 2,
    entries: 3,
    already: 0,
    starting: 1,
    edited: 0,
    cash: { amount: "980.1000", currency: "EUR" },
    prices_run: null,
    ...over,
  };
}

const TEO = { id: "c-1", name: "Teo", holdings: 0, accounts: 0 };

/** Children's savings on, with these children. */
function childrenOn(children = [TEO]) {
  server.use(
    http.get("/api/v1/settings/schema", () =>
      HttpResponse.json([
        {
          key: "navigation.enabled_pages",
          type: "json",
          is_secret: false,
          group: "general",
          label_key: "settings.navigation.pages",
          is_set: true,
          hint: null,
          value: ["home", "expenses", "plan", "investments", "children"],
        },
      ]),
    ),
    http.get("/api/v1/household/children", () =>
      HttpResponse.json({ enabled: true, children }),
    ),
  );
}

/** The server's side: the accounts, the preview and the commit, each recorded. */
function serve({
  accounts = [accountFixture()],
  preview = previewFixture(),
  result = resultFixture(),
}: {
  accounts?: ReturnType<typeof accountFixture>[];
  preview?: ImportPreview | (() => Response);
  result?: ImportResult | (() => Response);
} = {}) {
  const sent: { form?: FormData; commit?: ImportCommit; commits: number } = {
    commits: 0,
  };
  server.use(
    http.get("/api/v1/accounts", () => HttpResponse.json(accounts)),
    http.post(
      "/api/v1/investments/imports/xtb/preview",
      async ({ request }) => {
        sent.form = await request.formData();
        return typeof preview === "function"
          ? preview()
          : HttpResponse.json(preview);
      },
    ),
    http.post("/api/v1/investments/imports/commit", async ({ request }) => {
      sent.commit = (await request.json()) as ImportCommit;
      sent.commits += 1;
      return typeof result === "function"
        ? result()
        : HttpResponse.json(result);
    }),
  );
  return sent;
}

async function open() {
  const NodeFile = await installNodeMultipart();
  const onClose = vi.fn();
  const user = userEvent.setup({ applyAccept: false });
  render(<ImportDialog onClose={onClose} />, { wrapper: TestProviders });
  const dialog = await screen.findByRole("dialog", {
    name: "Import from a broker",
  });
  return { user, onClose, dialog: within(dialog), NodeFile };
}

const statement = (NodeFile: typeof File, name = "EUR_51234567.xlsx") =>
  new NodeFile(["x"], name, {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });

/** Screen 1 filled in for XTB into a new account, then Review. */
async function toReview(account: "new" | "Broker One · EUR" = "new") {
  const opened = await open();
  const { user, dialog, NodeFile } = opened;
  await user.click(dialog.getByRole("radio", { name: /XTB/ }));
  await user.selectOptions(
    dialog.getByLabelText("Into account"),
    account === "new" ? "New account" : account,
  );
  await user.upload(
    dialog.getByLabelText("XTB statement (.xlsx or .zip)"),
    statement(NodeFile),
  );
  await user.click(dialog.getByRole("button", { name: "Review" }));
  const review = within(await screen.findByRole("dialog", { name: "Review" }));
  return { ...opened, review };
}

/** The review's lines, in their order (not the lots or the lines not imported). */
const linesOf = (review: ReturnType<typeof within>) => {
  const list = review.getAllByRole("list")[0]!;
  return within(list)
    .getAllByRole("listitem")
    .filter((li) => li.parentElement === list);
};

/** The listing chooser open under a line: its radios, its search and its buttons. */
const chooserOf = (review: ReturnType<typeof within>, name: string) =>
  within(
    review
      .getByRole("group", { name: `Listing for ${name}` })
      .closest("fieldset")!.parentElement!,
  );

/** A line of the review, by the ticker it shows. */
const rowOf = (review: ReturnType<typeof within>, symbol: string) =>
  within(
    linesOf(review).find((li) =>
      within(li).queryByText(symbol, { selector: "span.font-medium" }),
    )!,
  );

test("a listing that isn't certain must be chosen before Save", async () => {
  const sent = serve();
  const { user, review } = await toReview();
  // The lines needing a choice come first, then A–Z: GOOGC, META, then VUAA.
  expect(
    linesOf(review).map(
      (li) => li.querySelector("span.font-medium")?.textContent,
    ),
  ).toEqual(["GOOGC.US", "META.US", "VUAA"]);
  expect(rowOf(review, "META.US").getByText("No match: choose")).toBeVisible();
  expect(
    rowOf(review, "GOOGC.US").getByText("2 matches: choose"),
  ).toBeVisible();
  expect(review.getByText(/2 to choose/)).toHaveClass("text-warning");

  await user.click(review.getByRole("button", { name: "Save" }));
  expect(
    review.getByText("Choose a listing for 2 holdings, or Skip them."),
  ).toBeVisible();
  expect(sent.commits).toBe(0);
  expect(
    review.getByRole("button", { name: "Choose a listing for GOOGC.US" }),
  ).toHaveFocus();

  // GOOGC: one of its two matches, from the chooser under its row.
  await user.click(
    review.getByRole("button", { name: "Choose a listing for GOOGC.US" }),
  );
  const chooser = chooserOf(review, "Alphabet C");
  expect(
    chooser.getByRole("radio", { name: /GOOG · Nasdaq · USD/ }),
  ).toHaveFocus();
  await user.click(chooser.getByRole("radio", { name: /GOOG · Nasdaq · USD/ }));
  await user.click(chooser.getByRole("button", { name: "Use" }));
  expect(
    review.queryByRole("group", { name: "Listing for Alphabet C" }),
  ).not.toBeInTheDocument();
  expect(
    review.getByRole("button", { name: "Change the listing for GOOGC.US" }),
  ).toHaveFocus();
  // META: skipped. Its row stays, muted, with Include.
  await user.click(review.getByRole("button", { name: "Skip META.US" }));
  expect(rowOf(review, "META.US").getByText("Skipped")).toBeVisible();
  expect(
    review.getByText("2 holdings · 3 lots · 1 skipped"),
  ).toBeInTheDocument();

  await user.click(review.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(sent.commits).toBe(1));
  // The statement's lines in its own order, META.US left out with its lots.
  expect(sent.commit!.positions).toEqual([
    {
      key: "VUAA.DE",
      listing: expect.objectContaining({ symbol: "VUAA", exchange: "GER" }),
      units: "10",
    },
    {
      key: "GOOGC.US",
      listing: expect.objectContaining({ symbol: "GOOG", exchange: "NMS" }),
      units: "8",
    },
  ]);
  expect(sent.commit!.lots.map((l) => l.position_key)).toEqual([
    "VUAA.DE",
    "VUAA.DE",
    "GOOGC.US",
  ]);
  expect(sent.commit).toMatchObject({
    broker: "xtb",
    new_account: { display_name: "XTB", currency: "EUR" },
    start_day: "2026-01-01",
    end_day: "2026-10-24",
  });
  expect(sent.commit).not.toHaveProperty("account_id");
});

test("two lines on one listing are both flagged until one changes", async () => {
  const sent = serve({
    preview: previewFixture({
      positions: previewFixture().positions.map((p) =>
        p.key === "GOOGC.US"
          ? { ...p, candidates: [VUAA, GOOG_A], selected: null }
          : p,
      ),
    }),
  });
  const { user, review } = await toReview();
  await user.click(
    review.getByRole("button", { name: "Choose a listing for GOOGC.US" }),
  );
  const chooser = chooserOf(review, "Alphabet C");
  await user.click(chooser.getByRole("radio", { name: /VUAA · Xetra/ }));
  await user.click(chooser.getByRole("button", { name: "Use" }));
  await user.click(review.getByRole("button", { name: "Skip META.US" }));

  const both = review
    .getAllByText(/^Same listing as /)
    .map((el) => el.textContent);
  expect(both.sort()).toEqual([
    "Same listing as GOOGC.US: choose another or Skip",
    "Same listing as VUAA.DE: choose another or Skip",
  ]);
  await user.click(review.getByRole("button", { name: "Save" }));
  expect(
    review.getByText("Choose a listing for 2 holdings, or Skip them."),
  ).toBeVisible();
  expect(sent.commits).toBe(0);

  // Skipping one clears both.
  await user.click(review.getByRole("button", { name: "Skip VUAA.DE" }));
  expect(review.queryByText(/^Same listing as /)).not.toBeInTheDocument();
});

test("marking lots as a child's is one picker per row, shown only with children on", async () => {
  serve({
    preview: previewFixture({
      lots: [
        ...previewFixture().lots,
        lot("VUAA.DE", "0999", { day: "2025-01-02", already: true }),
      ],
    }),
  });
  // Off: no For anywhere.
  const first = await toReview();
  await first.user.click(
    first.review.getByRole("button", { name: "Show 3 lots of VUAA.DE" }),
  );
  expect(
    first.review.queryByRole("combobox", { name: /^For: / }),
  ).not.toBeInTheDocument();
  expect(first.review.queryByLabelText("All lots for")).not.toBeInTheDocument();
});

test("with children on, each new lot has its For and All lots for sets the line", async () => {
  childrenOn();
  const sent = serve({
    preview: previewFixture({
      lots: [
        ...previewFixture().lots,
        lot("VUAA.DE", "0999", { day: "2025-01-02", already: true }),
      ],
    }),
  });
  const { user, review } = await toReview();
  await user.click(
    review.getByRole("button", { name: "Show 3 lots of VUAA.DE" }),
  );
  const pickers = review.getAllByRole("combobox", { name: /^For: / });
  // One per new lot: not the one already imported, nor the starting units.
  expect(pickers.map((p) => p.getAttribute("aria-label"))).toEqual([
    "For: 12 Mar 2025 buy of 3",
    "For: 2 Apr 2025 buy of 3",
  ]);
  expect(
    within(pickers[0]!)
      .getAllByRole("option")
      .map((o) => o.textContent),
  ).toEqual(["Household", "Teo"]);
  expect(review.getByText("Already imported")).toBeVisible();

  await user.selectOptions(pickers[1]!, "Teo");
  expect(review.getByLabelText("All lots for")).toHaveDisplayValue("Mixed");
  await user.selectOptions(review.getByLabelText("All lots for"), "Teo");
  expect(pickers.map((p) => (p as HTMLSelectElement).value)).toEqual([
    "c-1",
    "c-1",
  ]);

  await user.click(review.getByRole("button", { name: "Skip META.US" }));
  await user.click(review.getByRole("button", { name: "Skip GOOGC.US" }));
  await user.click(review.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(sent.commits).toBe(1));
  expect(
    sent.commit!.lots.map((l) => [l.external_id, l.owner_child_id]),
  ).toEqual([
    ["1001", "c-1"],
    ["1002", "c-1"],
    ["0999", null],
  ]);
});

test("into an account in a child's name, no For: the account decides", async () => {
  childrenOn();
  serve({
    accounts: [
      accountFixture({
        id: "a-child",
        display_name: "Junior broker",
        owner_child_id: "c-1",
      }),
    ],
  });
  const { user, review } = await toReview(
    "Junior broker · EUR" as "Broker One · EUR",
  );
  expect(review.getByText(/In Teo's name/)).toBeVisible();
  await user.click(
    review.getByRole("button", { name: "Show 2 lots of VUAA.DE" }),
  );
  expect(
    review.queryByRole("combobox", { name: /^For: / }),
  ).not.toBeInTheDocument();
});

test("an opening entry is explained, not an error", async () => {
  serve();
  const { user, review } = await toReview();
  const vuaa = rowOf(review, "VUAA");
  expect(vuaa.getByText("Starting units 4")).toBeVisible();
  expect(vuaa.getByText("Starting units 4")).not.toHaveClass("text-danger");
  expect(review.queryByRole("alert")).not.toBeInTheDocument();
  // Its tip says where it comes from, in fragments.
  expect(
    vuaa.getByRole("button", { name: "Where it comes from" }),
  ).toHaveAccessibleDescription("Statement 10 · lots 6");
  // In the lots, the starting units close the list, muted, as the household's.
  await user.click(
    review.getByRole("button", { name: "Show 2 lots of VUAA.DE" }),
  );
  const rows = vuaa.getAllByRole("listitem");
  const last = rows[rows.length - 1]!;
  expect(last).toHaveTextContent(/12 Mar 2025.*Starting units.*4/);
  expect(last).toHaveClass("text-text-muted");
});

test("a wrong file shows the server's message and keeps the dialog open", async () => {
  serve({
    preview: () =>
      problem(
        422,
        "unprocessable",
        "The file should be XTB's account history report: a .xlsx file, or a zip with one.",
      ),
  });
  const { user, dialog, NodeFile, onClose } = await open();
  await user.click(dialog.getByRole("radio", { name: /XTB/ }));
  await user.selectOptions(
    dialog.getByLabelText("Into account"),
    "Broker One · EUR",
  );
  await user.upload(
    dialog.getByLabelText("XTB statement (.xlsx or .zip)"),
    statement(NodeFile, "EUR_report.zip"),
  );
  await user.click(dialog.getByRole("button", { name: "Review" }));
  expect(await dialog.findByRole("alert")).toHaveTextContent(
    "The file should be XTB's account history report",
  );
  expect(onClose).not.toHaveBeenCalled();
  expect(
    screen.getByRole("dialog", { name: "Import from a broker" }),
  ).toBeInTheDocument();
  // That input comes back empty and focused; the broker and account stay.
  const input = dialog.getByLabelText(
    "XTB statement (.xlsx or .zip)",
  ) as HTMLInputElement;
  expect(input.files).toHaveLength(0);
  await waitFor(() => expect(input).toHaveFocus());
  expect(dialog.getByRole("radio", { name: /XTB/ })).toBeChecked();
  expect(dialog.getByLabelText("Into account")).toHaveDisplayValue(
    "Broker One · EUR",
  );
});

test("the first screen checks itself on Review: broker, then each file as picked", async () => {
  const sent = serve();
  const { user, dialog, NodeFile } = await open();
  await user.click(dialog.getByRole("button", { name: "Review" }));
  expect(dialog.getByText("Choose XTB or DEGIRO.")).toBeVisible();
  expect(dialog.getByRole("radio", { name: /XTB/ })).toHaveFocus();

  await user.click(dialog.getByRole("radio", { name: /DEGIRO/ }));
  // A wrong type is said at once, under its input.
  await user.upload(
    dialog.getByLabelText("Portfolio.csv"),
    new NodeFile(["x"], "Portfolio.xlsx"),
  );
  expect(dialog.getByText("Choose a .csv file.")).toBeVisible();
  await user.click(dialog.getByRole("button", { name: "Review" }));
  expect(dialog.getByText("Choose the account, or New account.")).toBeVisible();
  expect(dialog.getByText("Choose the file.")).toBeVisible();
  expect(dialog.getByLabelText("Into account")).toHaveFocus();
  expect(sent.form).toBeUndefined();
});

test("Set cash is on by default and sends the statement's cash; off leaves the balance", async () => {
  const sent = serve();
  const { user, review } = await toReview("Broker One · EUR");
  const cash = review.getByRole("switch", { name: "Set cash" });
  expect(cash).toHaveAttribute("aria-checked", "true");
  expect(review.getByText("€0.00 → €980.10")).toBeVisible();
  await user.click(cash);
  expect(review.getByText("€0.00 stays")).toBeVisible();
  await user.click(review.getByRole("button", { name: "Skip META.US" }));
  await user.click(review.getByRole("button", { name: "Skip GOOGC.US" }));
  await user.click(review.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(sent.commits).toBe(1));
  expect(sent.commit).toMatchObject({ account_id: "a-broker", cash: null });
});

test("cash in another currency: an existing account keeps its balance, a new one can take it", async () => {
  const sent = serve({ preview: previewFixture({ account_currency: "USD" }) });
  const first = await toReview("Broker One · EUR");
  const cash = first.review.getByRole("switch", { name: "Set cash" });
  expect(cash).toBeDisabled();
  expect(cash).toHaveAttribute("aria-checked", "false");
  expect(
    first.review.getByText("Statement in USD · Broker One in EUR"),
  ).toBeVisible();
  await first.user.click(first.review.getByRole("button", { name: "Back" }));

  // A new account: Use USD, and the cash is set in dollars.
  await first.user.selectOptions(
    first.dialog.getByLabelText("Into account"),
    "New account",
  );
  await first.user.click(first.dialog.getByRole("button", { name: "Review" }));
  const review = within(await screen.findByRole("dialog", { name: "Review" }));
  expect(
    review.getByText("Statement in USD · new account in EUR"),
  ).toBeVisible();
  await first.user.click(review.getByRole("button", { name: "Use USD" }));
  expect(review.getByRole("switch", { name: "Set cash" })).toHaveAttribute(
    "aria-checked",
    "true",
  );
  await first.user.click(review.getByRole("button", { name: "Skip META.US" }));
  await first.user.click(review.getByRole("button", { name: "Skip GOOGC.US" }));
  await first.user.click(review.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(sent.commits).toBe(1));
  expect(sent.commit).toMatchObject({
    new_account: { display_name: "XTB", currency: "USD" },
    cash: { amount: "980.10", currency: "USD" },
  });
});

test("Leave the import? on close after a change; an untouched review closes at once", async () => {
  serve();
  const { user, review, onClose } = await toReview();
  await user.click(review.getByRole("button", { name: "Skip META.US" }));
  await user.click(review.getAllByRole("button", { name: "Close" })[0]!);
  const leave = within(
    await screen.findByRole("dialog", { name: "Leave the import?" }),
  );
  expect(leave.getByText("Nothing is saved.")).toBeVisible();
  await user.click(leave.getByRole("button", { name: "Stay" }));
  expect(onClose).not.toHaveBeenCalled();
  expect(screen.getByRole("dialog", { name: "Review" })).toBeInTheDocument();

  await user.click(review.getAllByRole("button", { name: "Close" })[0]!);
  await user.click(
    within(
      await screen.findByRole("dialog", { name: "Leave the import?" }),
    ).getByRole("button", { name: "Leave" }),
  );
  expect(onClose).toHaveBeenCalledTimes(1);
});

test("an untouched review closes without asking", async () => {
  serve();
  const { user, review, onClose } = await toReview();
  await user.click(review.getAllByRole("button", { name: "Close" })[0]!);
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(
    screen.queryByRole("dialog", { name: "Leave the import?" }),
  ).not.toBeInTheDocument();
});

test("a refused commit names its line, keeps the choices, and says a child's earlier units stay the household's", async () => {
  childrenOn();
  let refuse = true;
  const sent = serve({
    result: () =>
      refuse
        ? problem(
            409,
            "conflict",
            "VUAA would go below zero units on 2 Apr 2025: check its lots",
          )
        : HttpResponse.json(resultFixture()),
  });
  const { user, review } = await toReview();
  await user.click(review.getByRole("button", { name: "Skip META.US" }));
  await user.click(review.getByRole("button", { name: "Skip GOOGC.US" }));
  await user.click(
    review.getByRole("button", { name: "Show 2 lots of VUAA.DE" }),
  );
  await user.selectOptions(review.getByLabelText("All lots for"), "Teo");
  await user.click(review.getByRole("button", { name: "Save" }));
  const alert = await review.findByRole("alert");
  expect(alert).toHaveTextContent(
    "VUAA would go below zero units on 2 Apr 2025: check its lots",
  );
  expect(alert).toHaveTextContent(
    "Units held before the statement stay the household's",
  );
  expect(
    rowOf(review, "VUAA").getAllByText(/would go below zero/).length,
  ).toBeGreaterThan(0);
  // The choices are kept: Save again.
  refuse = false;
  expect(rowOf(review, "META.US").getByText("Skipped")).toBeVisible();
  await user.click(review.getByRole("button", { name: "Save" }));
  expect(
    await screen.findByRole("dialog", { name: "Imported" }),
  ).toBeInTheDocument();
  expect(sent.commits).toBe(2);
});

test("the result counts what was saved and what was already there, and follows the prices", async () => {
  // The run is asked about at once: it answers after a moment, finished.
  server.use(
    http.get("/api/v1/jobs/runs/:id", async () => {
      await delay(300);
      return HttpResponse.json({
        id: "r-1",
        job_name: "investments.refresh_prices",
        status: "success",
        created_at: "2026-10-26T10:00:00Z",
        started_at: null,
        finished_at: null,
        error: null,
        metadata: { refreshed: 2, failed: 0 },
        payload: {},
      });
    }),
  );
  serve({
    result: resultFixture({
      holdings: 1,
      entries: 2,
      already: 3,
      starting: 1,
      prices_run: {
        id: "r-1",
        job_name: "investments.refresh_prices",
        status: "queued",
        created_at: "2026-10-26T10:00:00Z",
        started_at: null,
        finished_at: null,
        error: null,
        metadata: {},
        payload: {},
      },
    }),
  });
  const { user, review, onClose } = await toReview();
  await user.click(review.getByRole("button", { name: "Skip META.US" }));
  await user.click(review.getByRole("button", { name: "Skip GOOGC.US" }));
  await user.click(review.getByRole("button", { name: "Save" }));
  const done = within(await screen.findByRole("dialog", { name: "Imported" }));
  const figures = (label: string) =>
    done.getByText(label, { selector: "dt" }).nextElementSibling;
  expect(figures("Holdings")).toHaveTextContent("1");
  expect(figures("Lots")).toHaveTextContent("2");
  expect(done.getByText("3 already imported")).toBeVisible();
  expect(figures("Starting units")).toHaveTextContent("1");
  expect(figures("Skipped")).toHaveTextContent("3");
  expect(done.getByText("GOOGC.US, META.US, US500")).toBeVisible();
  expect(figures("Cash")).toHaveTextContent("€980.10");
  expect(done.queryByText("Units edited")).not.toBeInTheDocument();
  expect(done.getByText("Getting prices")).toBeVisible();

  expect(await done.findByText("Prices in")).toBeVisible();
  await user.click(done.getByRole("button", { name: "Done" }));
  expect(onClose).toHaveBeenCalled();
});

test("prices a London line's pence as pounds once its listing is in GBP", async () => {
  const VOD: Listing = listingFixture({
    kind: "stock",
    name: "Vodafone",
    symbol: "VOD",
    exchange: "LSE",
    exchange_name: "London",
    currency: "GBP",
    yahoo_symbol: "VOD.L",
  });
  serve({
    preview: previewFixture({
      positions: [
        {
          ...previewFixture().positions[0]!,
          key: "VOD.UK",
          name: "Vodafone",
          symbol: "VOD.UK",
          candidates: [VOD],
          units: "100",
        },
      ],
      lots: [lot("VOD.UK", "1", { units: "100", price: "7250" })],
      reconciliation: [
        {
          key: "VOD.UK",
          lots_units: "100",
          held_units: "0",
          statement_units: "100",
          gap: "0",
        },
      ],
    }),
  });
  const { user, review } = await toReview();
  await user.click(
    review.getByRole("button", { name: "Show 1 lot of VOD.UK" }),
  );
  expect(rowOf(review, "VOD").getAllByText(/£72\.50/).length).toBeGreaterThan(
    0,
  );
});

test("a line with no match opens on the search, prefilled but asked only once edited", async () => {
  const asked: string[] = [];
  server.use(
    http.get("/api/v1/investments/search", ({ request }) => {
      asked.push(new URL(request.url).searchParams.get("q") ?? "");
      return HttpResponse.json([]);
    }),
  );
  serve();
  const { user, review } = await toReview();
  await user.click(
    review.getByRole("button", { name: "Choose a listing for META.US" }),
  );
  const search = chooserOf(review, "Meta Platforms").getByRole("combobox", {
    name: "Another listing",
  });
  expect(search).toHaveFocus();
  expect(search).toHaveValue("Meta Platforms");
  expect(review.getByText("Enter to search")).toBeVisible();
  await new Promise((r) => setTimeout(r, 400));
  expect(asked).toEqual([]);
  await user.keyboard("{Enter}");
  await waitFor(() => expect(asked).toEqual(["Meta Platforms"]));
  // Escape closes the panel only, back to the row's button.
  await user.keyboard("{Escape}");
  expect(
    review.getByRole("button", { name: "Choose a listing for META.US" }),
  ).toHaveFocus();
  expect(screen.getByRole("dialog", { name: "Review" })).toBeInTheDocument();
});

test("Cancel stops a statement being read and leaves the first screen as it was", async () => {
  serve({
    preview: () => {
      throw new Error("never answered");
    },
  });
  server.use(
    http.post("/api/v1/investments/imports/xtb/preview", async () => {
      await delay("infinite");
      return HttpResponse.json(previewFixture());
    }),
  );
  const { user, dialog, NodeFile, onClose } = await open();
  await user.click(dialog.getByRole("radio", { name: /XTB/ }));
  await user.selectOptions(
    dialog.getByLabelText("Into account"),
    "Broker One · EUR",
  );
  await user.upload(
    dialog.getByLabelText("XTB statement (.xlsx or .zip)"),
    statement(NodeFile),
  );
  await user.click(dialog.getByRole("button", { name: "Review" }));
  const reading = await dialog.findByText(
    "Reading the statement · finding listings",
  );
  expect(reading.closest('[role="status"]')).not.toBeNull();
  expect(dialog.getByRole("radio", { name: /XTB/ })).toBeDisabled();
  await user.click(dialog.getByRole("button", { name: "Cancel" }));
  await waitFor(() =>
    expect(dialog.getByRole("radio", { name: /XTB/ })).toBeEnabled(),
  );
  expect(
    dialog.queryByText("Reading the statement · finding listings"),
  ).not.toBeInTheDocument();
  expect(dialog.queryByRole("alert")).not.toBeInTheDocument();
  expect(onClose).not.toHaveBeenCalled();
  expect(
    (dialog.getByLabelText("XTB statement (.xlsx or .zip)") as HTMLInputElement)
      .files,
  ).toHaveLength(1);
});

test("an upload limit in front of finpanel is said as such", async () => {
  serve({ preview: () => new Response("<html>413</html>", { status: 413 }) });
  const { user, dialog, NodeFile } = await open();
  await user.click(dialog.getByRole("radio", { name: /XTB/ }));
  await user.selectOptions(
    dialog.getByLabelText("Into account"),
    "Broker One · EUR",
  );
  await user.upload(
    dialog.getByLabelText("XTB statement (.xlsx or .zip)"),
    statement(NodeFile),
  );
  await user.click(dialog.getByRole("button", { name: "Review" }));
  expect(await dialog.findByRole("alert")).toHaveTextContent(
    "Over an upload limit set in front of finpanel · the import takes up to 5 MB",
  );
});

test("a new account is named after the broker until someone types a name; one owner, no groups", async () => {
  serve();
  const { user, dialog } = await open();
  await user.click(dialog.getByRole("radio", { name: /XTB/ }));
  const account = dialog.getByLabelText("Into account");
  // No child owns an account: no Household heading, New account last.
  expect(account.querySelectorAll("optgroup")).toHaveLength(1);
  expect(
    within(account)
      .getAllByRole("option")
      .map((o) => o.textContent),
  ).toEqual(["Choose", "Broker One · EUR", "New account"]);
  await user.selectOptions(account, "New account");
  expect(dialog.getByLabelText("Account name")).toHaveValue("XTB");
  await user.click(dialog.getByRole("radio", { name: /DEGIRO/ }));
  expect(dialog.getByLabelText("Account name")).toHaveValue("DEGIRO");
  await user.clear(dialog.getByLabelText("Account name"));
  await user.type(dialog.getByLabelText("Account name"), "My broker");
  await user.click(dialog.getByRole("radio", { name: /XTB/ }));
  expect(dialog.getByLabelText("Account name")).toHaveValue("My broker");
});

test("a new account named after its broker reads once in the review's header", async () => {
  serve();
  const { review } = await toReview();
  expect(
    review.getByText("XTB · new account · statement 1 Jan – 24 Oct 2026"),
  ).toBeVisible();
});

test("Escape on a changed review asks first", async () => {
  serve();
  const { user, review, onClose } = await toReview();
  await user.click(review.getByRole("button", { name: "Skip META.US" }));
  const dialog = screen.getByRole("dialog", { name: "Review" });
  const cancel = new Event("cancel", { cancelable: true });
  dialog.dispatchEvent(cancel);
  expect(cancel.defaultPrevented).toBe(true);
  expect(
    await screen.findByRole("dialog", { name: "Leave the import?" }),
  ).toBeInTheDocument();
  expect(onClose).not.toHaveBeenCalled();
});

test("a skipped line can still be given a listing, which includes it again", async () => {
  serve();
  const { user, review } = await toReview();
  await user.click(review.getByRole("button", { name: "Skip GOOGC.US" }));
  await user.click(
    review.getByRole("button", { name: "Choose a listing for GOOGC.US" }),
  );
  const chooser = chooserOf(review, "Alphabet C");
  // Use with nothing picked says so.
  await user.click(chooser.getByRole("button", { name: "Use" }));
  expect(chooser.getByText("Pick a listing, or search for one.")).toBeVisible();
  await user.click(chooser.getByRole("radio", { name: /GOOG · Nasdaq/ }));
  await user.click(chooser.getByRole("button", { name: "Use" }));
  expect(rowOf(review, "GOOG").queryByText("Skipped")).not.toBeInTheDocument();
  expect(
    review.getByRole("button", { name: "Skip GOOGC.US" }),
  ).toBeInTheDocument();
});

test("Show all lists every lot and moves focus to the first one it revealed", async () => {
  serve({
    preview: previewFixture({
      lots: Array.from({ length: 25 }, (_, i) =>
        lot("VUAA.DE", String(5000 + i), {
          day: `2025-04-${String(i + 1).padStart(2, "0")}`,
          units: "1",
        }),
      ),
      reconciliation: previewFixture().reconciliation.map((r) =>
        r.key === "VUAA.DE"
          ? { ...r, lots_units: "25", statement_units: "25", gap: "0" }
          : r,
      ),
    }),
  });
  const { user, review } = await toReview();
  await user.click(
    review.getByRole("button", { name: "Show 25 lots of VUAA.DE" }),
  );
  const lots = () =>
    rowOf(review, "VUAA")
      .getAllByRole("listitem")
      .filter((li) => /Apr 2025/.test(li.textContent ?? ""));
  expect(lots()).toHaveLength(20);
  await user.click(review.getByRole("button", { name: "Show all 25" }));
  expect(lots()).toHaveLength(25);
  expect(lots()[20]).toHaveFocus();
  expect(lots()[20]).toHaveTextContent("21 Apr 2025");
});
