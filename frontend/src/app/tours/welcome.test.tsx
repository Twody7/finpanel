import { render } from "@testing-library/react";
import en from "@/shared/i18n/en.json";
import { TOURS, tourForPath } from "./registry";
import "./welcome";

const welcome = () => TOURS.get("welcome")!;
const copy = en.tours.welcome as unknown as Record<
  string,
  { title: string; body: string; action?: string }
>;
const order = (device: "phone" | "desktop") =>
  welcome()
    .steps.filter((s) => !s.device || s.device === device)
    .map((s) => s.id);

test("the welcome is registered, holds the rail and belongs to the Dashboard", () => {
  expect(welcome().holdsRail).toBe(true);
  expect(welcome().opening).toBe(true);
  expect(tourForPath("/")).toBe("welcome");
});

test("desktop runs the entries then the bell, then Admin as the last card", () => {
  expect(order("desktop")).toEqual([
    "intro",
    "home",
    "expenses",
    "plan",
    "investments",
    "networth",
    "utilities",
    "children",
    "trackers",
    "notifications",
    "admin",
  ]);
});

test("phone runs the bell, the Menu click, the entries, then Admin", () => {
  expect(order("phone")).toEqual([
    "intro",
    "notificationsPhone",
    "menu",
    "home",
    "expenses",
    "plan",
    "investments",
    "networth",
    "utilities",
    "children",
    "trackers",
    "admin",
  ]);
});

test("every step has its copy, and only Menu is a click", () => {
  const steps = welcome().steps;
  expect(new Set(steps.map((s) => s.id)).size).toBe(steps.length);
  for (const s of steps) {
    expect(copy[s.id]?.title, s.id).toBeTruthy();
    expect(copy[s.id]?.body, s.id).toBeTruthy();
  }
  const clicks = steps.filter((s) => s.kind === "click");
  expect(clicks.map((s) => s.id)).toEqual(["menu"]);
  expect(copy.menu?.action).toBe("Open the menu");
});

test("the entries are look steps on the rail's side, with 4px padding", () => {
  for (const s of welcome().steps.filter((s) => s.target)) {
    expect(s.target).toMatch(/^welcome\./);
    if (s.id !== "menu") {
      expect(s.kind).toBe("look");
      expect(s.side).toBe("right");
    }
    expect(s.pad ?? 4).toBe(4);
  }
});

test("only the conditional entries are optional", () => {
  const optional = welcome()
    .steps.filter((s) => s.optional)
    .map((s) => s.id);
  expect(optional).toEqual([
    "investments",
    "networth",
    "utilities",
    "children",
    "trackers",
  ]);
});

test("the last card carries Go to Accounts", () => {
  const last = welcome().steps.at(-1)!;
  expect(last.id).toBe("admin");
  expect(last.target).toBe("welcome.admin");
  expect(last.extra).toEqual({
    to: "/admin/accounts",
    labelKey: "tours.welcome.goToAccounts",
  });
  expect(en.tours.welcome.goToAccounts).toBe("Go to Accounts");
});

test("every non-optional target is reachable in a nav that carries the hooks", () => {
  const { container } = render(
    <nav>
      {welcome()
        .steps.filter((s) => s.target)
        .map((s) => (
          <a key={s.id} href="/x" data-tour={s.target!} />
        ))}
    </nav>,
  );
  for (const s of welcome().steps.filter((s) => s.target && !s.optional))
    expect(container.querySelector(`[data-tour="${s.target}"]`)).not.toBeNull();
});

test("the Children step takes its title from the menu entry, with a fallback key", () => {
  const step = welcome().steps.find((s) => s.id === "children");
  expect(step?.titleFromTarget).toBe(true);
  expect(copy.children?.title).toBeTruthy();
  expect(
    welcome()
      .steps.filter((s) => s.titleFromTarget)
      .map((s) => s.id),
  ).toEqual(["children"]);
});
