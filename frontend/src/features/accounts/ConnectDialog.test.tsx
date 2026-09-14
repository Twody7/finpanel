import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TestProviders } from "@/test/providers";
import { server, http, HttpResponse } from "@/test/server";
import { ConnectDialog } from "./ConnectDialog";

const banks = [
  {
    name: "Mock ASPSP",
    country: "PT",
    bic: "MOCKPTP1",
    logo: null,
    psu_types: ["personal"],
    beta: false,
    max_consent_days: 180,
  },
  {
    name: "BBVA",
    country: "PT",
    bic: "BBVAPTPL",
    logo: null,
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
