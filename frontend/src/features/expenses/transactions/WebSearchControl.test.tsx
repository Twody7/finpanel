import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient } from "@tanstack/react-query";
import { http, HttpResponse, server } from "@/test/server";
import { TestProviders } from "@/test/providers";
import { txn } from "../fixtures";
import { searchSchema } from "../testing";
import { WebSearchControl } from "./WebSearchControl";

const bakery = txn({
  id: "t1",
  description: "Corner Bakery",
  search_text: "Corner Bakery",
});

test("opens the household's engine in a new tab, with only the cleaned text", async () => {
  server.use(searchSchema({ engine: "duckduckgo" }));
  render(
    <TestProviders>
      <WebSearchControl row={bakery} tabbable onOpenResults={() => {}} />
    </TestProviders>,
  );
  const link = await screen.findByRole("link", {
    name: "Search DuckDuckGo for “Corner Bakery” (opens in a new tab)",
  });
  expect(link).toHaveAttribute(
    "href",
    "https://duckduckgo.com/?q=Corner%20Bakery",
  );
  expect(link).toHaveAttribute("target", "_blank");
  expect(link).toHaveAttribute("rel", "noopener noreferrer");
  expect(link).toHaveAttribute("tabindex", "0");
});

test("Google until the household chooses another engine", async () => {
  render(
    <TestProviders>
      <WebSearchControl
        row={bakery}
        tabbable={false}
        onOpenResults={() => {}}
      />
    </TestProviders>,
  );
  const link = await screen.findByRole("link", {
    name: "Search Google for “Corner Bakery” (opens in a new tab)",
  });
  expect(link).toHaveAttribute(
    "href",
    "https://www.google.com/search?q=Corner%20Bakery",
  );
  // Tabbable only on the active row.
  expect(link).toHaveAttribute("tabindex", "-1");
});

test("the text is encoded whole: an ampersand can't start a second parameter", async () => {
  render(
    <TestProviders>
      <WebSearchControl
        row={{ ...bakery, search_text: "Acme Gym & Spa" }}
        tabbable
        onOpenResults={() => {}}
      />
    </TestProviders>,
  );
  expect(
    await screen.findByRole("link", { name: /Acme Gym & Spa/ }),
  ).toHaveAttribute(
    "href",
    "https://www.google.com/search?q=Acme%20Gym%20%26%20Spa",
  );
});

test("nothing to search, no control", () => {
  render(
    <TestProviders>
      <WebSearchControl
        row={{ ...bakery, search_text: "" }}
        tabbable
        onOpenResults={() => {}}
      />
    </TestProviders>,
  );
  expect(screen.queryByRole("link")).not.toBeInTheDocument();
  expect(screen.queryByRole("button")).not.toBeInTheDocument();
});

test("with a Brave key, the button opens the in-app results", async () => {
  server.use(searchSchema({ brave: true }));
  const open = vi.fn();
  render(
    <TestProviders>
      <WebSearchControl row={bakery} tabbable onOpenResults={open} />
    </TestProviders>,
  );
  await userEvent.setup().click(
    await screen.findByRole("button", {
      name: "Search the web for “Corner Bakery”",
    }),
  );
  expect(open).toHaveBeenCalledWith(bakery);
  expect(screen.queryByRole("link")).not.toBeInTheDocument();
});

test("size md, with the phone sheet's 44px box, for the link and the button alike", async () => {
  const view = render(
    <TestProviders>
      <WebSearchControl
        row={bakery}
        size="md"
        className="h-11 w-11"
        tabbable
        onOpenResults={() => {}}
      />
    </TestProviders>,
  );
  const link = await screen.findByRole("link", {
    name: "Search Google for “Corner Bakery” (opens in a new tab)",
  });
  expect(link).toHaveClass("h-11", "w-11");
  expect(link.querySelector("svg")).toHaveClass("h-4", "w-4");
  view.unmount();

  server.use(searchSchema({ brave: true }));
  render(
    <TestProviders>
      <WebSearchControl
        row={bakery}
        size="md"
        className="h-11 w-11"
        tabbable
        onOpenResults={() => {}}
      />
    </TestProviders>,
  );
  const button = await screen.findByRole("button", {
    name: "Search the web for “Corner Bakery”",
  });
  expect(button).toHaveClass("h-11", "w-11");
  expect(button.querySelector("svg")).toHaveClass("h-4", "w-4");
});

test("small by default: a 32px control with a 14px icon", async () => {
  render(
    <TestProviders>
      <WebSearchControl row={bakery} tabbable onOpenResults={() => {}} />
    </TestProviders>,
  );
  const link = await screen.findByRole("link", { name: /search google/i });
  expect(link).toHaveClass("h-8", "w-8");
  expect(link.querySelector("svg")).toHaveClass("h-3.5", "w-3.5");
});

test("Space on the link does nothing: a link has no Space action, and the page stays put", async () => {
  render(
    <TestProviders>
      <WebSearchControl row={bakery} tabbable onOpenResults={() => {}} />
    </TestProviders>,
  );
  const link = await screen.findByRole("link", { name: /search google/i });
  // fireEvent returns false when the handler prevented the default (the page's scroll).
  expect(fireEvent.keyDown(link, { key: " " })).toBe(false);
  expect(fireEvent.keyDown(link, { key: "Enter" })).toBe(true);
});

test("rows mounting within a minute share one read of the settings", async () => {
  let reads = 0;
  server.use(
    http.get("/api/v1/settings/schema", () => {
      reads += 1;
      return HttpResponse.json([]);
    }),
  );
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const view = render(
    <TestProviders queryClient={queryClient}>
      <WebSearchControl row={bakery} tabbable onOpenResults={() => {}} />
    </TestProviders>,
  );
  await screen.findByRole("link", { name: /search google/i });
  view.unmount();
  render(
    <TestProviders queryClient={queryClient}>
      <WebSearchControl row={bakery} tabbable onOpenResults={() => {}} />
    </TestProviders>,
  );
  await screen.findByRole("link", { name: /search google/i });
  expect(reads).toBe(1);
});
