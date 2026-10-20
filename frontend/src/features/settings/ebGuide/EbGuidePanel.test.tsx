import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { delay } from "msw";
import { GuidePanelHost, useGuide } from "@/app/guide";
import { TestProviders } from "@/test/providers";
import { server, http, HttpResponse, problem } from "@/test/server";
import {
  STORAGE_KEY,
  progressActions,
  resetEbGuideProgress,
} from "./useEbGuideProgress";

const realMatchMedia = window.matchMedia;
const APP_ID = "0f8e2c1a-5b7d-4e3f-9a6b-2c4d8e1f0a3b";
const CERT = {
  certificate_pem:
    "-----BEGIN CERTIFICATE-----\nabc\n-----END CERTIFICATE-----",
  fingerprint: "aa:bb:cc",
};

/** Docked from 1024px, a sheet below. */
function viewport(wide: boolean) {
  window.matchMedia = (query: string) =>
    ({
      matches: /min-width: ?1024px/.test(query) ? wide : true,
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    }) as MediaQueryList;
}

beforeEach(() => resetEbGuideProgress());
afterEach(() => {
  window.matchMedia = realMatchMedia;
  vi.restoreAllMocks();
  resetEbGuideProgress();
});

function withCertificate() {
  server.use(
    http.get("/api/v1/settings/enable-banking/certificate", () =>
      HttpResponse.json(CERT),
    ),
  );
}

function withAppId(value: string | null) {
  server.use(
    http.get("/api/v1/settings/schema", () =>
      HttpResponse.json([
        {
          key: "enable_banking.app_id",
          type: "string",
          is_secret: false,
          group: "enable_banking",
          label_key: "settings.eb.app_id",
          is_set: value !== null,
          hint: null,
          value,
        },
      ]),
    ),
  );
}

function withConnections(n: number) {
  server.use(
    http.get("/api/v1/banking/connections", () =>
      HttpResponse.json(Array.from({ length: n }, (_, i) => ({ id: `c${i}` }))),
    ),
  );
}

function GuideState() {
  const { open, stepId } = useGuide();
  return <p>guide: {open ? stepId : "closed"}</p>;
}

/** Opens the guide as a reload would find it: open, at `step` (or wherever it resumes). */
function renderGuide(step: string | null = null, extra?: React.ReactNode) {
  sessionStorage.setItem(
    "finpanel.guide.v1",
    JSON.stringify({ open: true, guideId: "enable-banking", stepId: step }),
  );
  const utils = render(
    <TestProviders>
      {extra}
      <GuideState />
      <GuidePanelHost />
    </TestProviders>,
  );
  return { ...utils, user: userEvent.setup() };
}

const stepList = () => screen.findByRole("list", { name: "Setup steps" });
const rows = async () => within(await stepList()).getAllByRole("button");
/** A row as a screen reader reads it: "3. Title", plus "(Done)" once done. */
const rowText = (row: HTMLElement) =>
  row.querySelector("span.flex-1")!.textContent!;
const heading = (name: string | RegExp) =>
  screen.findByRole("heading", { level: 3, name });

test("Production shows 9 steps numbered 1 to 9; Sandbox 7, without the policies and linking", async () => {
  const { user } = renderGuide("choose");
  let list = await rows();
  expect(list).toHaveLength(9);
  expect(list.map(rowText)).toEqual([
    "1. Choose real banks or test banks",
    "2. Check your privacy policy and terms pages",
    "3. Start a new application in Enable Banking",
    "4. Tell Enable Banking that finpanel makes the key",
    "5. Fill in your application's details",
    "6. Give Enable Banking finpanel's certificate",
    "7. Bring the Application ID back to finpanel",
    "8. Link your bank accounts in Enable Banking",
    "9. Connect your banks in finpanel",
  ]);

  await user.click(screen.getByRole("radio", { name: "Test banks (Sandbox)" }));
  list = await rows();
  expect(list).toHaveLength(7);
  expect(list.map(rowText)).toEqual([
    "1. Choose real banks or test banks (Done)",
    "2. Start a new application in Enable Banking",
    "3. Tell Enable Banking that finpanel makes the key",
    "4. Fill in your application's details",
    "5. Give Enable Banking finpanel's certificate",
    "6. Bring the Application ID back to finpanel",
    "7. Connect your banks in finpanel",
  ]);
  // The header says which banks, once chosen.
  expect(
    screen.getByRole("complementary", { name: "Set up Enable Banking" }),
  ).toHaveTextContent("Test banks (Sandbox)");
});

test("the environment choice is a guide choice: a radio pair that says nothing is saved", async () => {
  renderGuide("choose");
  const group = await screen.findByRole("group", {
    name: "Which banks will you use?",
  });
  expect(within(group).getAllByRole("radio")).toHaveLength(2);
  expect(
    within(group).getByRole("radio", { name: "Real banks (Production)" }),
  ).not.toBeChecked();
  expect(group).toHaveTextContent(
    "This only changes the steps below. Nothing is saved.",
  );
});

describe("the https warning", () => {
  test("shows for Production with an http:// redirect URL, with the HTTPS guide", async () => {
    server.use(
      http.get("/api/v1/banking/callback-url", () =>
        HttpResponse.json({
          url: "http://localhost:8080/api/v1/banking/callback",
        }),
      ),
    );
    const { user } = renderGuide("choose");
    await user.click(
      await screen.findByRole("radio", { name: "Real banks (Production)" }),
    );
    const title = await screen.findByText(
      "Production needs an https:// address",
    );
    const alert = title.closest('[role="status"]')!;
    expect(alert).toHaveTextContent(
      "This finpanel opens at http://localhost:8080",
    );
    expect(
      within(alert as HTMLElement).getByRole("link", {
        name: /open the https guide/i,
      }),
    ).toHaveAttribute(
      "href",
      expect.stringMatching(/docs\/guides\/https\.md$/),
    );

    await user.click(
      screen.getByRole("radio", { name: "Test banks (Sandbox)" }),
    );
    expect(
      screen.queryByText("Production needs an https:// address"),
    ).not.toBeInTheDocument();
  });

  test("an https:// address is confirmed instead, and the step ticks", async () => {
    progressActions.setEnv("production");
    renderGuide("choose");
    expect(
      await screen.findByText(
        "This finpanel's address is https://finpanel.example. That works for Production.",
      ),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/needs an https:\/\/ address/),
    ).not.toBeInTheDocument();
    const first = (await rows())[0]!;
    expect(first).toHaveTextContent("(Done)");
  });

  test("never while the redirect URL loads", async () => {
    server.use(
      http.get("/api/v1/banking/callback-url", async () => {
        await delay("infinite");
        return HttpResponse.json({
          url: "http://localhost:8080/api/v1/banking/callback",
        });
      }),
    );
    progressActions.setEnv("production");
    renderGuide("choose");
    await heading("Choose real banks or test banks");
    expect(
      screen.queryByText(/needs an https:\/\/ address/),
    ).not.toBeInTheDocument();
  });

  test("never when the redirect URL can't be read", async () => {
    server.use(
      http.get("/api/v1/banking/callback-url", () =>
        problem(500, "server_error"),
      ),
    );
    progressActions.setEnv("production");
    renderGuide("choose");
    await heading("Choose real banks or test banks");
    await waitFor(() =>
      expect(
        screen.queryByText(/that works for production/i),
      ).not.toBeInTheDocument(),
    );
    expect(
      screen.queryByText(/needs an https:\/\/ address/),
    ).not.toBeInTheDocument();
  });
});

describe("the privacy and terms step", () => {
  test("offers this finpanel's own pages, built from its public address, to copy", async () => {
    const { user } = renderGuide("policies");
    await heading("Check your privacy policy and terms pages");
    const writeText = vi.spyOn(navigator.clipboard, "writeText");
    expect(
      await screen.findByText("https://finpanel.example/legal/privacy"),
    ).toBeInTheDocument();
    await user.click(
      screen.getByRole("button", { name: "Copy privacy policy link" }),
    );
    expect(writeText).toHaveBeenLastCalledWith(
      "https://finpanel.example/legal/privacy",
    );
    await user.click(screen.getByRole("button", { name: "Copy terms link" }));
    expect(writeText).toHaveBeenLastCalledWith(
      "https://finpanel.example/legal/terms",
    );
  });

  test("keeps the fallback: the texts to publish yourself, with Copy", async () => {
    const { user } = renderGuide("policies");
    expect(
      await screen.findByText(
        "finpanel already serves both pages at the addresses above, and Enable Banking has accepted links that open only on a private network when an application was registered with them. Only if it asks for links it can open, publish the texts yourself — a GitHub gist works — and use those links.",
      ),
    ).toBeInTheDocument();
    await user.click(screen.getByText("Publish the texts yourself"));
    const writeText = vi.spyOn(navigator.clipboard, "writeText");
    const privacy = screen.getByText(/^finpanel is a personal, self-hosted/);
    await user.click(
      screen.getByRole("button", { name: "Copy privacy policy text" }),
    );
    expect(writeText).toHaveBeenLastCalledWith(privacy.textContent);
    await user.click(screen.getByRole("button", { name: "Copy terms text" }));
    expect(writeText).toHaveBeenLastCalledWith(
      expect.stringMatching(/^finpanel is a private, non-commercial/),
    );
  });

  test("an own link shows no error while typing, one on blur, and step 5 offers a valid one", async () => {
    const { user } = renderGuide("policies");
    await user.click(await screen.findByText("Publish the texts yourself"));
    const privacy = screen.getByLabelText("Your privacy policy link");
    await user.type(privacy, "https://gi");
    expect(screen.queryByText(/enter the full link/i)).not.toBeInTheDocument();
    await user.clear(privacy);
    await user.type(privacy, "gist.github.com/x");
    await user.tab();
    expect(
      await screen.findByText("Enter the full link, starting with https://."),
    ).toBeInTheDocument();

    await user.clear(privacy);
    await user.type(privacy, "https://gist.github.com/me/privacy");
    expect(screen.queryByText(/enter the full link/i)).not.toBeInTheDocument();
    await user.tab();

    await user.click((await rows())[4]!);
    await heading("Fill in your application's details");
    const writeText = vi.spyOn(navigator.clipboard, "writeText");
    await user.click(
      screen.getByRole("button", { name: "Copy privacy policy link" }),
    );
    expect(writeText).toHaveBeenLastCalledWith(
      "https://gist.github.com/me/privacy",
    );
    // Terms has no own link: finpanel's page is offered.
    await user.click(screen.getByRole("button", { name: "Copy terms link" }));
    expect(writeText).toHaveBeenLastCalledWith(
      "https://finpanel.example/legal/terms",
    );
  });
});

test("an own link edited into an invalid one is no longer offered in step 5", async () => {
  const { user } = renderGuide("policies");
  await user.click(await screen.findByText("Publish the texts yourself"));
  const privacy = screen.getByLabelText("Your privacy policy link");
  await user.type(privacy, "https://gist.github.com/me/privacy");
  await user.tab();
  await user.clear(privacy);
  await user.type(privacy, "gist.github.com/me/privacy-v2");
  await user.tab();
  expect(
    await screen.findByText("Enter the full link, starting with https://."),
  ).toBeInTheDocument();

  await user.click((await rows())[4]!);
  await heading("Fill in your application's details");
  const writeText = vi.spyOn(navigator.clipboard, "writeText");
  await user.click(
    screen.getByRole("button", { name: "Copy privacy policy link" }),
  );
  // The old link isn't current any more: finpanel's own page is offered until a valid one.
  expect(writeText).toHaveBeenLastCalledWith(
    "https://finpanel.example/legal/privacy",
  );
});

describe("the privacy and terms step's address states", () => {
  const fallback = () => screen.findByText("Publish the texts yourself");

  test("while the address loads: placeholders, no links, no error, and the fallback", async () => {
    server.use(
      http.get("/api/v1/banking/callback-url", async () => {
        await delay("infinite");
        return HttpResponse.json({
          url: "https://x.example/api/v1/banking/callback",
        });
      }),
    );
    renderGuide("policies");
    await heading("Check your privacy policy and terms pages");
    expect(await fallback()).toBeInTheDocument();
    expect(screen.queryByText(/\/legal\//)).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Copy privacy policy link" }),
    ).not.toBeInTheDocument();
  });

  test("when the address can't be read: says so, and keeps the fallback", async () => {
    server.use(
      http.get("/api/v1/banking/callback-url", () =>
        problem(500, "server_error"),
      ),
    );
    renderGuide("policies");
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "finpanel couldn't read its redirect URL from the server.",
    );
    expect(await fallback()).toBeInTheDocument();
    expect(screen.queryByText(/\/legal\//)).not.toBeInTheDocument();
  });

  test("when the redirect URL isn't in the usual form: says the pages can't be worked out, and keeps the fallback", async () => {
    server.use(
      http.get("/api/v1/banking/callback-url", () =>
        HttpResponse.json({ url: "https://finpanel.example/elsewhere" }),
      ),
    );
    renderGuide("policies");
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(
      "finpanel can't work out the addresses of its privacy and terms pages from its redirect URL.",
    );
    expect(alert).not.toHaveTextContent(/couldn't read/);
    expect(await fallback()).toBeInTheDocument();
    expect(screen.queryByText(/\/legal\//)).not.toBeInTheDocument();
  });
});

test("Enable Banking's labels in the actions stand out", async () => {
  renderGuide("key");
  await heading("Tell Enable Banking that finpanel makes the key");
  const label = screen.getByText(
    '"Generate outside the browser and import public certificate"',
  );
  expect(label.tagName).toBe("SPAN");
  expect(label).toHaveClass("font-medium");
  expect(label.closest("li")).toHaveTextContent(
    /^Under step 2 of the form, select/,
  );
});

test("leaving the step stops looking for the Application ID field", async () => {
  const { user, unmount } = renderGuide("appId");
  await user.click(
    await screen.findByRole("button", {
      name: "Go to the Application ID field",
    }),
  );
  unmount();
  // The field turns up later (another page): a guide that has gone must not grab focus.
  const late = document.createElement("input");
  late.id = "setting-enable_banking.app_id";
  document.body.appendChild(late);
  await new Promise((r) => setTimeout(r, 300));
  expect(late).not.toHaveFocus();
  late.remove();
});

describe("Go to the Application ID field", () => {
  const BUTTON = { name: "Go to the Application ID field" };
  afterEach(() => {
    window.history.replaceState({}, "", "/");
    document.getElementById("setting-enable_banking.app_id")?.remove();
  });
  function addField() {
    const field = document.createElement("input");
    field.id = "setting-enable_banking.app_id";
    document.body.appendChild(field);
    return field;
  }
  /** The guide open at step 7 as a sheet, on `path`, with a navigate that moves the address. */
  function sheetAt(path: string) {
    viewport(false);
    window.history.replaceState({}, "", path);
    sessionStorage.setItem(
      "finpanel.guide.v1",
      JSON.stringify({
        open: true,
        guideId: "enable-banking",
        stepId: "appId",
      }),
    );
    const navigate = vi.fn(({ to }: { to: string }) =>
      window.history.pushState({}, "", to),
    );
    render(
      <TestProviders navigate={navigate}>
        <GuideState />
        <GuidePanelHost />
      </TestProviders>,
    );
    return { navigate, user: userEvent.setup() };
  }

  test("in the setup wizard away from its Integrations step, the button isn't offered", async () => {
    window.history.replaceState({}, "", "/setup");
    renderGuide("appId");
    await heading("Bring the Application ID back to finpanel");
    expect(screen.queryByRole("button", BUTTON)).not.toBeInTheDocument();
  });

  test("in the setup wizard on its Integrations step, it focuses the wizard's own field", async () => {
    window.history.replaceState({}, "", "/setup");
    const navigate = vi.fn();
    sessionStorage.setItem(
      "finpanel.guide.v1",
      JSON.stringify({
        open: true,
        guideId: "enable-banking",
        stepId: "appId",
      }),
    );
    render(
      <TestProviders navigate={navigate}>
        <GuidePanelHost />
      </TestProviders>,
    );
    await heading("Bring the Application ID back to finpanel");
    // The wizard reaches its Integrations step while the guide is open.
    const field = addField();
    await userEvent.setup().click(await screen.findByRole("button", BUTTON));
    expect(field).toHaveFocus();
    expect(navigate).not.toHaveBeenCalled();
  });

  test("from the sheet on another page: goes to Integrations and focuses the field there", async () => {
    const { navigate, user } = sheetAt("/expenses");
    await user.click(await screen.findByRole("button", BUTTON));
    await waitFor(() =>
      expect(navigate).toHaveBeenCalledWith({ to: "/admin/integrations" }),
    );
    const field = addField();
    await waitFor(() => expect(field).toHaveFocus());
  });

  test("a page change while it looks stops the search: the field on that page keeps its hands off", async () => {
    const { navigate, user } = sheetAt("/expenses");
    await user.click(await screen.findByRole("button", BUTTON));
    await waitFor(() => expect(navigate).toHaveBeenCalled());
    // The person moves on before the card shows up.
    window.history.pushState({}, "", "/accounts");
    await new Promise((r) => setTimeout(r, 150));
    const field = addField();
    await new Promise((r) => setTimeout(r, 300));
    expect(field).not.toHaveFocus();
  });
});

test("step 5 lists Enable Banking's boxes in its order, with the redirect URL to copy", async () => {
  const { user } = renderGuide("details");
  await heading("Fill in your application's details");
  const table = screen.getByRole("table");
  const labels = within(table)
    .getAllByRole("rowheader")
    .map((h) => h.textContent);
  expect(labels).toEqual([
    "1. “Application name”",
    "2. “Allowed redirect URLs (one per line)”",
    "3. “Application description”",
    "4. “Email for data protection matters”",
    "5. “Privacy URL of the application”",
    "6. “Terms URL of the application”",
  ]);
  const writeText = vi.spyOn(navigator.clipboard, "writeText");
  await user.click(
    await within(table).findByRole("button", { name: "Copy redirect URL" }),
  );
  expect(writeText).toHaveBeenLastCalledWith(
    "https://finpanel.example/api/v1/banking/callback",
  );
});

describe("step 6, the certificate", () => {
  test("without a key, Generate key pair is the only primary and the footer turns secondary", async () => {
    renderGuide("certificate");
    const generate = await screen.findByRole("button", {
      name: "Generate key pair",
    });
    const next = screen.getByRole("button", { name: "Next step" });
    expect(generate.className).toContain("bg-primary");
    expect(next.className).not.toContain("bg-primary");
    expect(
      screen.getByText(/finpanel has no key pair yet/i),
    ).toBeInTheDocument();
  });

  test("with a key, the certificate is offered to copy and the footer ticks the step", async () => {
    withCertificate();
    const { user } = renderGuide("certificate");
    const copy = await screen.findByRole("button", {
      name: "Copy public certificate",
    });
    expect(
      screen.queryByRole("button", { name: "Generate key pair" }),
    ).not.toBeInTheDocument();
    const writeText = vi.spyOn(navigator.clipboard, "writeText");
    await user.click(copy);
    expect(writeText).toHaveBeenLastCalledWith(CERT.certificate_pem);
    await user.click(screen.getByRole("button", { name: "Done, next step" }));
    await heading("Bring the Application ID back to finpanel");
    expect((await rows())[5]).toHaveTextContent("(Done)");
  });

  test("a new key un-ticks it: the tick was for the old certificate", async () => {
    progressActions.setTicked("certificate", true, "old:fingerprint");
    withCertificate();
    renderGuide("certificate");
    await screen.findByRole("button", { name: "Copy public certificate" });
    expect(
      screen.getByRole("checkbox", { name: "I've done this" }),
    ).not.toBeChecked();
  });

  test("a key that can't be read is never treated as no key: no Generate, and Try again", async () => {
    let fail = true;
    server.use(
      http.get("/api/v1/settings/enable-banking/certificate", () =>
        fail ? problem(500, "server_error") : HttpResponse.json(CERT),
      ),
    );
    const { user } = renderGuide("certificate");
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(
      "finpanel couldn't read its signing key from the server, so it can't tell whether one exists.",
    );
    expect(
      screen.queryByRole("button", { name: "Generate key pair" }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText(/no key pair yet/i)).not.toBeInTheDocument();
    expect(
      screen.queryByText(/^Click "Generate key pair"/),
    ).not.toBeInTheDocument();

    fail = false;
    await user.click(within(alert).getByRole("button", { name: "Try again" }));
    expect(
      await screen.findByRole("button", { name: "Copy public certificate" }),
    ).toBeInTheDocument();
  });

  test("the panel never offers Regenerate or a private key field", async () => {
    withCertificate();
    renderGuide("certificate");
    await screen.findByRole("button", { name: "Copy public certificate" });
    expect(
      screen.queryByRole("button", { name: /regenerate/i }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText(/private key/i)).not.toBeInTheDocument();
  });
});

describe("step 7, the Application ID", () => {
  test("ticks only after a test passed for the saved ID; another ID un-ticks it", async () => {
    withAppId(APP_ID);
    progressActions.recordProbe(APP_ID, true);
    const { unmount } = renderGuide("appId");
    await heading("Bring the Application ID back to finpanel");
    expect(await screen.findByText("Done")).toBeInTheDocument();
    unmount();

    withAppId("11111111-2222-3333-4444-555555555555");
    renderGuide("appId");
    await heading("Bring the Application ID back to finpanel");
    expect(
      await screen.findByText(
        /Saved\. Click "Test connection" to finish this step\./,
      ),
    ).toBeInTheDocument();
    expect((await rows())[6]).not.toHaveTextContent("(Done)");
    // A derived step: the footer moves on without ticking, and says who ticks it.
    expect(
      screen.getByRole("button", { name: "Next step" }),
    ).toBeInTheDocument();
    expect(
      screen.getByText("finpanel ticks this step when it sees the result."),
    ).toBeInTheDocument();
  });

  test("Go to the Application ID field focuses the card's field, beside the docked guide", async () => {
    const { user } = renderGuide(
      "appId",
      <input id="setting-enable_banking.app_id" aria-label="Application ID" />,
    );
    await user.click(
      await screen.findByRole("button", {
        name: "Go to the Application ID field",
      }),
    );
    expect(screen.getByLabelText("Application ID")).toHaveFocus();
    expect(screen.getByText("guide: appId")).toBeInTheDocument();
  });

  test("as a sheet, it closes the sheet first, then focuses the field", async () => {
    viewport(false);
    const { user } = renderGuide(
      "appId",
      <input id="setting-enable_banking.app_id" aria-label="Application ID" />,
    );
    await user.click(
      await screen.findByRole("button", {
        name: "Go to the Application ID field",
      }),
    );
    expect(await screen.findByText("guide: closed")).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByLabelText("Application ID")).toHaveFocus(),
    );
  });
});

test("step 9 ticks once a bank is connected", async () => {
  withConnections(1);
  renderGuide("connect");
  await heading("Connect your banks in finpanel");
  await waitFor(async () =>
    expect((await rows())[8]).toHaveTextContent("(Done)"),
  );
  expect(screen.getByRole("link", { name: "Go to Accounts" })).toHaveAttribute(
    "href",
    "/admin/accounts",
  );
  expect(screen.getByRole("button", { name: "Finish" })).toBeInTheDocument();
});

test("Sandbox's last step signs in at the test bank, not at the bank once more", async () => {
  progressActions.setEnv("sandbox");
  renderGuide("connect");
  await heading("Connect your banks in finpanel");
  expect(
    screen.getByText(
      "You sign in at the test bank and approve. That gives finpanel read access.",
    ),
  ).toBeInTheDocument();
  expect(screen.queryByText(/once more/)).not.toBeInTheDocument();
});

test("Finish shows that it is set up, and Close guide closes it", async () => {
  const { user } = renderGuide("connect");
  await user.click(await screen.findByRole("button", { name: "Finish" }));
  expect(
    await screen.findByText("Enable Banking is set up", {
      selector: ":not([aria-live])",
    }),
  ).toBeInTheDocument();
  expect(
    await screen.findByRole("button", { name: "Copy redirect URL" }),
  ).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Close guide" }));
  expect(screen.getByText("guide: closed")).toBeInTheDocument();
  expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!).finishedOn).toMatch(
    /^\d{4}-\d{2}-\d{2}$/,
  );
});

describe("manual ticks", () => {
  test("persist in this browser across a remount", async () => {
    const { user, unmount } = renderGuide("start");
    await heading("Start a new application in Enable Banking");
    await user.click(screen.getByRole("checkbox", { name: "I've done this" }));
    unmount();
    renderGuide("start");
    await heading("Start a new application in Enable Banking");
    expect(
      screen.getByRole("checkbox", { name: "I've done this" }),
    ).toBeChecked();
  });

  test("Done, next step ticks the step and moves on", async () => {
    const { user } = renderGuide("key");
    await heading("Tell Enable Banking that finpanel makes the key");
    await user.click(screen.getByRole("button", { name: "Done, next step" }));
    await heading("Fill in your application's details");
    expect((await rows())[3]).toHaveTextContent("(Done)");
    await user.click(screen.getByRole("button", { name: "Back" }));
    await heading("Tell Enable Banking that finpanel makes the key");
  });

  test("a throwing localStorage keeps the guide usable", async () => {
    // Only the guide's own key: the panel's open state (sessionStorage) still works.
    const { getItem, setItem } = Storage.prototype;
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(function (
      this: Storage,
      key: string,
    ) {
      if (key === STORAGE_KEY) throw new Error("blocked");
      return getItem.call(this, key);
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
      this: Storage,
      key: string,
      value: string,
    ) {
      if (key === STORAGE_KEY) throw new Error("blocked");
      setItem.call(this, key, value);
    });
    const { user } = renderGuide("start");
    await heading("Start a new application in Enable Banking");
    await user.click(screen.getByRole("checkbox", { name: "I've done this" }));
    expect(
      screen.getByRole("checkbox", { name: "I've done this" }),
    ).toBeChecked();
    await user.click(screen.getByRole("button", { name: "Done, next step" }));
    await heading("Tell Enable Banking that finpanel makes the key");
  });
});

describe("opening", () => {
  test("opens at the first step not done, marked as the current row", async () => {
    progressActions.setEnv("sandbox");
    progressActions.setTicked("start", true);
    renderGuide(null);
    await heading("Tell Enable Banking that finpanel makes the key");
    const current = (await rows()).find((r) => r.getAttribute("aria-current"));
    expect(current).toHaveAttribute("aria-current", "step");
    expect(current).toHaveTextContent(
      "Tell Enable Banking that finpanel makes the key",
    );
    expect(await screen.findByText("guide: key")).toBeInTheDocument();
  });

  test("opens where the person left off, when they moved", async () => {
    progressActions.setCurrent("details");
    renderGuide(null);
    await heading("Fill in your application's details");
  });

  test("at troubleshoot, the troubleshooting is open", async () => {
    renderGuide("troubleshoot");
    expect(
      await screen.findByRole("heading", {
        level: 4,
        name: /refused this server's redirect URL/,
      }),
    ).toBeInTheDocument();
    expect(
      await screen.findByRole("button", { name: "Copy redirect URL" }),
    ).toBeInTheDocument();
  });
});

test("a change of step is announced, opening is not", async () => {
  const { user } = renderGuide("choose");
  await heading("Choose real banks or test banks");
  const live = document.querySelector(
    '[aria-live="polite"].sr-only:not(:empty)',
  );
  expect(live).toBeNull();
  await user.click(screen.getByRole("button", { name: "Next step" }));
  await waitFor(() =>
    expect(
      screen.getByText(
        "Step 2 of 9: Check your privacy policy and terms pages",
      ),
    ).toHaveAttribute("aria-live", "polite"),
  );
});

describe("on a phone", () => {
  test("the step list folds into one line that opens it", async () => {
    viewport(false);
    const { user } = renderGuide("start");
    await heading("Start a new application in Enable Banking");
    expect(
      screen.queryByRole("list", { name: "Setup steps" }),
    ).not.toBeInTheDocument();
    const toggle = screen.getByRole("button", {
      name: "Step 3 of 9 · Show all steps",
    });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    await user.click(toggle);
    expect(await stepList()).toBeInTheDocument();
  });

  test("a pick from the folded list leaves focus on the fold, not the page", async () => {
    viewport(false);
    const { user } = renderGuide("start");
    await heading("Start a new application in Enable Banking");
    await user.click(
      screen.getByRole("button", { name: "Step 3 of 9 · Show all steps" }),
    );
    const list = await stepList();
    await user.click(within(list).getAllByRole("button")[4]!);
    expect(
      await screen.findByRole("button", {
        name: "Step 5 of 9 · Show all steps",
      }),
    ).toHaveFocus();
  });
});

describe("opening Enable Banking", () => {
  test("on a wide screen, a window that leaves the guide's width free", async () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    vi.spyOn(window.screen, "availWidth", "get").mockReturnValue(1920);
    vi.spyOn(window.screen, "availHeight", "get").mockReturnValue(1080);
    const { user } = renderGuide("start");
    await user.click(
      await screen.findByRole("button", {
        name: "Open Enable Banking beside this page",
      }),
    );
    expect(open).toHaveBeenCalledTimes(1);
    const [url, target, features] = open.mock.calls[0]!;
    expect(url).toBe("https://enablebanking.com/cp/applications");
    expect(target).toBe("_blank");
    expect(features).toContain("noopener");
    expect(features).toContain("noreferrer");
    // jsdom's window is 1024px wide: the panel is its 22rem floor (352px).
    expect(features).toContain(`width=${1920 - 352 - 24}`);
    expect(features).toContain("left=0");
    expect(
      screen.getByText(
        "It opens in its own window, on the left. Keep this guide on the right.",
      ),
    ).toBeInTheDocument();
  });

  test("on a narrow screen, a plain new tab", async () => {
    viewport(false);
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    const { user } = renderGuide("start");
    await user.click(
      await screen.findByRole("button", {
        name: "Open Enable Banking beside this page",
      }),
    );
    expect(open).toHaveBeenCalledWith(
      "https://enablebanking.com/cp/applications",
      "_blank",
      "noopener,noreferrer",
    );
    expect(
      screen.getByText(
        "It opens in a new tab. Come back to this tab to copy each value.",
      ),
    ).toBeInTheDocument();
  });
});

test("a screenshot slot carries its alt text once, enlarges, and stands in quietly when missing", async () => {
  const { user } = renderGuide("key");
  await heading("Tell Enable Banking that finpanel makes the key");
  const alt =
    'Step 2 of the form, with "Generate outside the browser and import public certificate" selected.';
  const enlarge = screen.getByRole("button", {
    name: `Enlarge screenshot: ${alt}`,
  });
  const img = enlarge.querySelector("img")!;
  expect(img).toHaveAttribute(
    "src",
    "/guide/enable-banking/eb-03-key-option.webp",
  );
  expect(img).toHaveAttribute("loading", "lazy");
  // Read once: the button's name carries it, so the visible caption is hidden from
  // screen readers.
  const caption = screen.getByText(alt, { selector: "figcaption" });
  expect(caption).toHaveAttribute("aria-hidden", "true");

  await user.click(enlarge);
  const dialog = screen.getByRole("dialog", { name: alt });
  // The dialog's title names it; the image doesn't say it again.
  expect(within(dialog).getByRole("presentation")).toHaveAttribute("alt", "");
  await user.click(screen.getByRole("button", { name: "Close" }));

  fireEvent.error(img);
  expect(
    await screen.findByText(
      "Screenshot not available yet. Look for the labels in quotes.",
    ),
  ).toBeInTheDocument();
  expect(screen.getByRole("img", { name: alt })).not.toHaveAttribute("src");
});
