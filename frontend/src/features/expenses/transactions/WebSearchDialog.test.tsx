import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient } from "@tanstack/react-query";
import { delay, http, HttpResponse } from "msw";
import { problem, server } from "@/test/server";
import { TestProviders } from "@/test/providers";
import { txn } from "../fixtures";
import { searchSchema } from "../testing";
import { WebSearchDialog } from "./WebSearchDialog";

/** The dialog's own status lines: while it is open, the toasts' live region sits inside it too. */
const ownStatus = (dialog: HTMLElement) =>
  within(dialog)
    .queryAllByRole("status")
    .filter((el) => !el.closest("[data-toasts]"));

const bakery = txn({ id: "t1", search_text: "Corner Bakery" });
const URL_T1 = "/api/v1/transactions/t1/web-search";

const renderDialog = () =>
  render(
    <TestProviders>
      <WebSearchDialog row={bakery} onClose={() => {}} />
    </TestProviders>,
  );

const openIn = () =>
  screen.getByRole("link", { name: "Open in Google (opens in a new tab)" });

test("lists the results as links that open in a new tab, with a way out to the engine", async () => {
  server.use(
    searchSchema({ brave: true }),
    http.get(URL_T1, () =>
      HttpResponse.json({
        query: "Corner Bakery",
        results: [
          {
            title: "Corner Bakery & Café",
            url: "https://www.bakery.example/menu",
            snippet: "Fresh bread daily",
          },
          {
            title: "Corner Bakery reviews",
            url: "https://reviews.example/corner-bakery",
            snippet: "",
          },
        ],
      }),
    ),
  );
  renderDialog();
  expect(
    screen.getByRole("dialog", { name: "Web results for “Corner Bakery”" }),
  ).toBeInTheDocument();
  const result = await screen.findByRole("link", {
    name: "Corner Bakery & Café (opens in a new tab)",
  });
  expect(result).toHaveAttribute("href", "https://www.bakery.example/menu");
  expect(result).toHaveAttribute("rel", "noopener noreferrer");
  expect(result).toHaveAttribute("target", "_blank");
  // The host, without its "www.".
  expect(screen.getByText("bakery.example")).toBeInTheDocument();
  expect(screen.getByText("reviews.example")).toBeInTheDocument();
  expect(screen.getByText("Fresh bread daily")).toBeInTheDocument();
  const dialog = screen.getByRole("dialog");
  expect(ownStatus(dialog)).toHaveLength(1);
  expect(ownStatus(dialog)[0]).toHaveTextContent("2 results");
  expect(
    screen.getByText(
      "Found by Brave Search from this entry’s cleaned-up description.",
    ),
  ).toBeInTheDocument();
  expect(openIn()).toHaveAttribute(
    "href",
    "https://www.google.com/search?q=Corner%20Bakery",
  );
  expect(openIn()).toHaveAttribute("target", "_blank");
  expect(openIn()).toHaveAttribute("rel", "noopener noreferrer");
  // Beside the results it steps back: they are the point.
  expect(openIn()).not.toHaveClass("bg-primary");
});

test("a result's markup stays text", async () => {
  server.use(
    searchSchema({ brave: true }),
    http.get(URL_T1, () =>
      HttpResponse.json({
        query: "Corner Bakery",
        results: [
          {
            title: "<b>Bakery</b>",
            url: "https://bakery.example/",
            snippet: "<img src=x onerror=alert(1)>Fresh",
          },
        ],
      }),
    ),
  );
  const { container } = renderDialog();
  expect(
    await screen.findByRole("link", {
      name: "<b>Bakery</b> (opens in a new tab)",
    }),
  ).toBeInTheDocument();
  expect(
    screen.getByText("<img src=x onerror=alert(1)>Fresh"),
  ).toBeInTheDocument();
  expect(container.ownerDocument.querySelector("dialog b")).toBeNull();
  expect(container.ownerDocument.querySelector("dialog img")).toBeNull();
});

test("no results says so, and the engine becomes the way on", async () => {
  server.use(
    searchSchema({ brave: true }),
    http.get(URL_T1, () =>
      HttpResponse.json({ query: "Corner Bakery", results: [] }),
    ),
  );
  renderDialog();
  expect(
    await screen.findByText("Brave Search found nothing for this description."),
  ).toBeInTheDocument();
  expect(openIn()).toHaveClass("bg-primary");
});

test("409: the key is gone, the note says so and the rows go back to links", async () => {
  let schemaCalls = 0;
  server.use(
    http.get("/api/v1/settings/schema", () => {
      schemaCalls += 1;
      return HttpResponse.json([]);
    }),
    http.get(URL_T1, () =>
      problem(
        409,
        "conflict",
        "No Brave Search API key is set: add one in Admin → Integrations, or open the search in a new tab",
      ),
    ),
  );
  renderDialog();
  const note = await screen.findByText(
    "In-app results are off: no Brave Search API key is set any more.",
  );
  expect(note.closest("[role=status]")).not.toBeNull();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  // The settings schema is fetched again, so useWebSearch drops in-app mode.
  await waitFor(() => expect(schemaCalls).toBe(2));
  expect(
    screen.queryByText(
      "Found by Brave Search from this entry’s cleaned-up description.",
    ),
  ).not.toBeInTheDocument();
  expect(openIn()).toHaveClass("bg-primary");
});

test("422: the server's sentence, as a status", async () => {
  server.use(
    searchSchema({ brave: true }),
    http.get(URL_T1, () =>
      problem(
        422,
        "unprocessable",
        "This entry's description has nothing to search for",
      ),
    ),
  );
  renderDialog();
  const note = await screen.findByText(
    "This entry's description has nothing to search for",
  );
  expect(note.closest("[role=status]")).not.toBeNull();
  expect(openIn()).toHaveClass("bg-primary");
});

test("429: finpanel's own limit, and Try again asks once more", async () => {
  let calls = 0;
  server.use(
    searchSchema({ brave: true }),
    http.get(URL_T1, () => {
      calls += 1;
      return calls === 1
        ? problem(429, "too-many-requests", "Too many requests")
        : HttpResponse.json({
            query: "Corner Bakery",
            results: [
              {
                title: "Corner Bakery & Café",
                url: "https://bakery.example/",
                snippet: "",
              },
            ],
          });
    }),
  );
  renderDialog();
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "That’s more searches in a minute than finpanel allows. Wait a minute, then try again, or open Google.",
  );
  expect(openIn()).toHaveClass("bg-primary");
  await userEvent
    .setup()
    .click(screen.getByRole("button", { name: "Try again" }));
  expect(
    await screen.findByRole("link", {
      name: "Corner Bakery & Café (opens in a new tab)",
    }),
  ).toBeInTheDocument();
  expect(calls).toBe(2);
});

test("502 about the key: says why and leads to Integrations", async () => {
  server.use(
    searchSchema({ brave: true }),
    http.get(URL_T1, () =>
      problem(
        502,
        "search-key-refused",
        "Brave Search refused the API key: check it in Admin → Integrations",
      ),
    ),
  );
  renderDialog();
  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent("refused the API key");
  expect(
    screen.getByRole("link", { name: "Go to Integrations" }),
  ).toHaveAttribute("href", "/admin/integrations");
  expect(
    screen.queryByRole("button", { name: "Try again" }),
  ).not.toBeInTheDocument();
  expect(openIn()).toHaveClass("bg-primary");
});

test("502 otherwise: says why and offers Try again", async () => {
  server.use(
    searchSchema({ brave: true }),
    http.get(URL_T1, () =>
      problem(
        502,
        "bad-gateway",
        "Brave Search did not answer: try again, or open the search in a new tab",
      ),
    ),
  );
  renderDialog();
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Brave Search did not answer",
  );
  expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
  expect(
    screen.queryByRole("link", { name: "Go to Integrations" }),
  ).not.toBeInTheDocument();
});

test("the problem's type, not its words, says the key was refused", async () => {
  server.use(
    searchSchema({ brave: true }),
    http.get(URL_T1, () =>
      problem(502, "bad-gateway", "The API key service is down: try again"),
    ),
  );
  renderDialog();
  await screen.findByRole("alert");
  expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
  expect(
    screen.queryByRole("link", { name: "Go to Integrations" }),
  ).not.toBeInTheDocument();
});

test("results stay cached for half an hour: a reopened entry spends no quota", async () => {
  let calls = 0;
  server.use(
    searchSchema({ brave: true }),
    http.get(URL_T1, () => {
      calls += 1;
      return HttpResponse.json({ query: "Corner Bakery", results: [] });
    }),
  );
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const view = render(
    <TestProviders queryClient={queryClient}>
      <WebSearchDialog row={bakery} onClose={() => {}} />
    </TestProviders>,
  );
  await screen.findByText(/found nothing/i);
  const query = queryClient
    .getQueryCache()
    .find({ queryKey: ["web-search", "t1", "Corner Bakery"] });
  expect(query?.gcTime).toBe(30 * 60_000);
  view.unmount();
  render(
    <TestProviders queryClient={queryClient}>
      <WebSearchDialog row={bakery} onClose={() => {}} />
    </TestProviders>,
  );
  await screen.findByText(/found nothing/i);
  expect(calls).toBe(1);
});

test("while it searches, a status says so and no results show", async () => {
  server.use(
    searchSchema({ brave: true }),
    http.get(URL_T1, async () => {
      await delay("infinite");
      return HttpResponse.json({ query: "", results: [] });
    }),
  );
  renderDialog();
  const dialog = screen.getByRole("dialog");
  await waitFor(() => expect(ownStatus(dialog)).toHaveLength(1));
  expect(ownStatus(dialog)[0]).toHaveTextContent("Searching Brave");
  expect(
    screen.queryByRole("list", { name: "Results" }),
  ).not.toBeInTheDocument();
  // Even while it loads, the engine is one click away.
  expect(openIn()).not.toHaveClass("bg-primary");
});
