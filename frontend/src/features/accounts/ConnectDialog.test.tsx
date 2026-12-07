import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TestProviders } from "@/test/providers";
import { server, http, HttpResponse } from "@/test/server";
import { ConnectDialog } from "./ConnectDialog";

function household(overrides: Record<string, unknown> = {}) {
  server.use(
    http.get("/api/v1/household", () =>
      HttpResponse.json({
        id: "h",
        name: "My household",
        base_currency: "EUR",
        locale: "en-GB",
        number_format: "auto",
        setup_completed: true,
        setup_progress: {},
        ...overrides,
      }),
    ),
  );
}

const banks = [
  {
    name: "Mock ASPSP",
    country: "PT",
    bic: "MOCKPTP1",
    psu_types: ["personal"],
    beta: false,
    max_consent_days: 180,
  },
  {
    name: "BBVA",
    country: "PT",
    bic: "BBVAPTPL",
    psu_types: ["personal"],
    beta: false,
    max_consent_days: 90,
  },
];

test("filters banks by name and sends the browser to the chosen one", async () => {
  const assign = vi.fn();
  vi.stubGlobal("location", { ...window.location, assign });
  server.use(
    http.get("/api/v1/banking/banks", () => HttpResponse.json(banks)),
    http.post("/api/v1/banking/authorizations", () =>
      HttpResponse.json(
        { url: "https://bank.example/authorize" },
        { status: 201 },
      ),
    ),
  );
  const user = userEvent.setup();
  render(<ConnectDialog open onClose={() => {}} />, { wrapper: TestProviders });

  await user.selectOptions(await screen.findByLabelText(/country/i), "PT");
  // A filter over real buttons, not a <select>: a country can hold hundreds of banks.
  await user.type(await screen.findByLabelText(/search/i), "mock");
  expect(
    screen.queryByRole("button", { name: /BBVA/ }),
  ).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: /Mock ASPSP/ }));

  expect(await screen.findByText(/lasts until/i)).toBeInTheDocument();
  const go = screen.getByRole("button", { name: /continue to mock aspsp/i });
  await user.click(go);
  // Disabled immediately, or a double click opens two authorisations at the bank.
  expect(go).toBeDisabled();
  expect(assign).toHaveBeenCalledWith("https://bank.example/authorize");
});

test("never sends the browser to an address that isn't https", async () => {
  const assign = vi.fn();
  vi.stubGlobal("location", { ...window.location, assign });
  server.use(
    http.get("/api/v1/banking/banks", () => HttpResponse.json(banks)),
    http.post("/api/v1/banking/authorizations", () =>
      HttpResponse.json({ url: "javascript:alert(1)" }, { status: 201 }),
    ),
  );
  const user = userEvent.setup();
  render(<ConnectDialog open onClose={() => {}} />, { wrapper: TestProviders });
  await user.selectOptions(await screen.findByLabelText(/country/i), "PT");
  await user.click(await screen.findByRole("button", { name: /Mock ASPSP/ }));
  await user.click(
    screen.getByRole("button", { name: /continue to mock aspsp/i }),
  );
  expect(await screen.findAllByText(/something went wrong/i)).not.toHaveLength(
    0,
  );
  expect(assign).not.toHaveBeenCalled();
});

test("names countries in English for a pt-PT household, not Portuguese", async () => {
  // countryLabel used to take the household locale, so the whole bank-connect country
  // picker (the primary onboarding flow) rendered in Portuguese for this household:
  // Espanha, Alemanha, França, Reino Unido... A country name is vocabulary, so it must
  // follow the UI language instead.
  household({ locale: "pt-PT" });
  server.use(http.get("/api/v1/banking/banks", () => HttpResponse.json([])));
  render(<ConnectDialog open onClose={() => {}} />, { wrapper: TestProviders });

  const countryField = await screen.findByLabelText(/country/i);
  expect(
    within(countryField).getByRole("option", { name: "Spain" }),
  ).toBeInTheDocument();
  expect(
    within(countryField).getByRole("option", { name: "Germany" }),
  ).toBeInTheDocument();
  expect(
    within(countryField).getByRole("option", { name: "United Kingdom" }),
  ).toBeInTheDocument();
  expect(
    within(countryField).queryByText(/Espanha|Alemanha|França|Reino Unido/i),
  ).not.toBeInTheDocument();
});

test("the consent-duration sentence spells the month in English, in day-first order", async () => {
  // formatDate(..., locale, {dateStyle: "long"}) used to take the household locale, so a
  // pt-PT household read "23 de março de 2027" inside an otherwise English sentence. This is
  // the composed-tag case: English vocabulary (the month name), household region (day-first
  // order) — "23 March 2027", not the US-ordered "March 23, 2027" a bare "en" would give.
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    vi.setSystemTime(new Date("2026-09-24T12:00:00Z"));
    household({ locale: "pt-PT" });
    server.use(
      http.get("/api/v1/banking/banks", () => HttpResponse.json(banks)),
    );
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    render(<ConnectDialog open onClose={() => {}} />, {
      wrapper: TestProviders,
    });

    await user.selectOptions(await screen.findByLabelText(/country/i), "PT");
    await user.click(await screen.findByRole("button", { name: /Mock ASPSP/ }));

    // Mock ASPSP's max_consent_days is 180; from the fixed "now" above that lands on
    // 2027-03-23.
    expect(await screen.findByText(/23 March 2027/)).toBeInTheDocument();
    expect(screen.queryByText(/março/i)).not.toBeInTheDocument();
  } finally {
    vi.useRealTimers();
  }
});

test("says so when the provider cannot be reached", async () => {
  server.use(
    http.get("/api/v1/banking/banks", () =>
      HttpResponse.json(
        {
          type: "https://finpanel.dev/problems/bad-gateway",
          title: "x",
          status: 502,
          detail: "The bank could not be reached. Try again shortly.",
        },
        { status: 502 },
      ),
    ),
  );
  const user = userEvent.setup();
  render(<ConnectDialog open onClose={() => {}} />, { wrapper: TestProviders });
  await user.selectOptions(await screen.findByLabelText(/country/i), "PT");
  expect(await screen.findByText(/could not be reached/i)).toBeInTheDocument();
});

test("a chosen bank can be swapped for another without changing country", async () => {
  server.use(http.get("/api/v1/banking/banks", () => HttpResponse.json(banks)));
  const user = userEvent.setup();
  render(<ConnectDialog open onClose={() => {}} />, { wrapper: TestProviders });

  await user.click(await screen.findByRole("button", { name: /BBVA/ }));
  expect(
    screen.getByRole("button", { name: /continue to bbva/i }),
  ).toBeInTheDocument();

  await user.click(
    screen.getByRole("button", { name: /choose another bank/i }),
  );
  expect(
    screen.queryByRole("button", { name: /continue to/i }),
  ).not.toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: /Mock ASPSP/ }),
  ).toBeInTheDocument();
});

test("a search that matches nothing says so instead of leaving a blank list", async () => {
  server.use(http.get("/api/v1/banking/banks", () => HttpResponse.json(banks)));
  const user = userEvent.setup();
  render(<ConnectDialog open onClose={() => {}} />, { wrapper: TestProviders });

  await user.type(await screen.findByLabelText(/search/i), "zzz");
  expect(screen.getByText(/no banks match/i)).toBeInTheDocument();
});

async function authorizeWith(response: () => Response) {
  server.use(
    http.get("/api/v1/banking/banks", () => HttpResponse.json(banks)),
    http.post("/api/v1/banking/authorizations", response),
  );
  const user = userEvent.setup();
  render(<ConnectDialog open onClose={() => {}} />, { wrapper: TestProviders });
  await user.click(await screen.findByRole("button", { name: /Mock ASPSP/ }));
  await user.click(
    screen.getByRole("button", { name: /continue to mock aspsp/i }),
  );
}

test("a refused redirect URL names the address to allow, with a copy button and the setup guide", async () => {
  await authorizeWith(() =>
    HttpResponse.json(
      {
        type: "https://finpanel.dev/problems/redirect-not-allowed",
        title: "Redirect URL not allowed",
        status: 409,
        detail: "Enable Banking doesn't allow finpanel's callback address.",
        callback_url: "https://finpanel.example/api/v1/banking/callback",
      },
      { status: 409 },
    ),
  );
  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent(
    "Enable Banking refused finpanel's redirect URL",
  );
  expect(
    await within(alert).findByText(
      "https://finpanel.example/api/v1/banking/callback",
    ),
  ).toBeInTheDocument();
  expect(
    within(alert).getByRole("button", { name: /copy/i }),
  ).toBeInTheDocument();
  expect(
    within(alert).getByRole("button", { name: "Open the setup guide" }),
  ).toBeInTheDocument();
  expect(within(alert).queryByRole("link")).not.toBeInTheDocument();
});

test("another provider configuration refusal shows the server's detail without a redirect URL", async () => {
  await authorizeWith(() =>
    HttpResponse.json(
      {
        type: "https://finpanel.dev/problems/provider-misconfigured",
        title: "Provider not set up",
        status: 409,
        detail: "Enable Banking answered WRONG_REQUEST_PARAMETERS.",
      },
      { status: 409 },
    ),
  );
  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent("Enable Banking refused the request");
  expect(alert).toHaveTextContent("WRONG_REQUEST_PARAMETERS");
  expect(
    within(alert).getByRole("button", { name: "Open the setup guide" }),
  ).toBeInTheDocument();
  expect(
    screen.queryByText("https://finpanel.example/api/v1/banking/callback"),
  ).not.toBeInTheDocument();
});
