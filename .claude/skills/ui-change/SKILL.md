---
name: ui-change
description: Use for any change to what a finpanel user sees or does in the frontend (layout, components, copy, charts, dialogs, flows, loading/error states) — the review, layout, feedback, copy and verification rules learned from the Brand Kit v2 UI/UX review, checked before the change is considered done.
---

# finpanel UI change checklist

Every rule here was learned the hard way: each one fixes something the owner had to point out
during the page-by-page UI/UX review. Read it before starting, and go through "Done means" before
reporting. The design-system rules in `CLAUDE.md` (tokens, `src/shared/ui`, one primary button,
cards never nested) still apply on top of this.

## 1. Before building

- **Get a UX review first.** Describe the screen and the intended change to a subagent acting as a
  senior UX designer, give it the component files, and ask for a concrete spec (placement, order,
  labels, states, widths, accessibility). Implement the spec. Where you deviate, say so and why.
- **Real choices go to the person, with pictures.** When there are genuinely different
  directions (not a conventional default), offer 2–3 options with ASCII mockups or live variants
  injected in the browser, and recommend one. Don't ask about things with an obvious answer.
- **Stay generic: the code is public and other households run it.** No logic tuned to one household's spreadsheet, bank or
  labels; no hard-coded word lists guessing meaning (month names, "Total" in N languages). Show the
  data as it is and let the person map it, with conveniences rather than heuristics. Never copy
  real amounts, merchants or labels from screenshots or QA data into code, tests or fixtures.

## 2. Layout

- **Fill wide screens with something useful, not air.** Pages cap at 2240px (`max-w-content`) and
  the owner works at 2560px. Check that the content uses that width meaningfully. Don't stretch a
  table across the page either; size it to its content and give the rest to something that adds
  information (e.g. a details panel).
- **Peer cards share a row and an equal height** (`CardRow`; the rule is app-wide). A list and the
  details of its selected row are not peers: use `items-start`, keep the detail `sticky`, and don't
  let the long list stretch the short panel into an empty box.
- **Components that live at several widths decide by their own width:** container queries
  (`[container-type:inline-size]` + `[@container(min-width:44rem)]:…`) rather than viewport
  breakpoints, so the same panel works beside a list and inside a dialog.
- **A dialog keeps one width.** Expanding a `<details>` or loading content must not resize it; use
  `Dialog size="md"` (or a fixed width) and let long content wrap or scroll inside.
- **Form actions sit bottom-right of their card** (`mt-auto flex justify-end`); Back is on the
  left, the primary action on the right.
- **Never insert content above the control just clicked.** A status card appearing above a table
  shifts the rows under the pointer and the next click lands on the wrong row. Put live status
  below, or reserve its space.
- **Action columns stay put.** The action every row has keeps the outer slot; conditional actions
  (e.g. Delete only when unused) go before it, so the column doesn't jitter row to row.
- **Selected and hover states:** the two backgrounds never touch each other and follow the
  container's corner radius; selection is not colour alone (an inset bar plus `aria-current`).
- **A scrollable list must show there is more:** a visible scrollbar, or a height that ends
  mid-item.
- **Charts:**
  - the plot keeps a fixed height whatever the data or legend;
  - views that toggle share one scale and one y-axis;
  - legends are aligned the same way across cards;
  - every drawn line (e.g. an average) has its value printed or in a tooltip;
  - tooltips follow the pointer on wide targets and never jump after appearing;
  - a running month is marked "so far" wherever its figure appears;
  - amounts respect Hide amounts (`Sensitive`).

## 3. Feedback and states

- **A spinner lasts as long as the work, not the HTTP call.** "Sync all" or "Run now" only
  enqueues; keep the spinner until the job run finishes (poll it). Each item of a batch action
  gets its own spinner.
- **Looping a TanStack mutation:** the per-call `mutate(x, { onSuccess })` callback only fires for
  the *latest* call. Use `mutateAsync(x).then(…)` per item.
- **Nothing fails silently.** If work can't run (e.g. the integration isn't configured), the row
  that asked says why and links to where it can be fixed.
- **Errors name the exact problem and the next step** ("the Application ID is empty: paste it
  from …, then save"). Never point the person to the page they are already on.
- **An action that uses saved values is disabled until unsaved edits are saved,** with a hint
  saying so (e.g. Test connection).
- **Background work is visible:** queued and running runs are listed with their state, a spinner
  while running, and the elapsed time. A queued run stays "queued" until it really starts; a run a
  restart cut off is failed as interrupted on worker start, never left spinning forever.
- **Undo restores everything the action changed,** not just the main value (category *and* its
  source rule, the rule's suggestions, the pattern). Trust the server's snapshot over local
  guesses.
- **Destructive actions:** offer Delete only when nothing references the thing (check generically,
  e.g. via the schema's foreign keys) and confirm it. Otherwise offer Archive, and say why.
- **Loading and empty states have the final shape:** skeletons shaped like what they stand for,
  and empty states that say what will appear and how. Never a blank card.

## 4. Copy

- Say what a thing is in the person's terms: "Cash at a broker", not "Broker cash". Add a one-line
  hint under any option whose meaning isn't obvious.
- No trailing "…" on menu items or buttons.
- Vocabulary the owner chose — keep it consistent:
  - "categorise" / "categorised", and the to-do state "To categorise";
  - "Create rule", "Set by rule";
  - pending entries: "Bank still processing";
  - never "Uncategorised", "sort", "Remember" or "Provisional" in UI copy.
- Short month names (3 letters) wherever space is tight. Month initials only under narrow chart
  bars, with the full name in the tooltip and an sr-only table.

## 5. Interaction

- Keep keyboard shortcuts few and discoverable: one hint line, not a list. Prefer the visible
  convention, such as a select-all checkbox in the table header.
- Sortable data gets a clickable header (e.g. Date oldest/newest first).
- Clicking anywhere on a row selects it, and so does focus landing inside it; no extra tab stop.
- Mount heavy popover or dialog contents only while open. Every row of a list otherwise holds a
  hidden copy, and an `autoFocus` inside fires on mount. Use `Dialog initialFocus` instead.
- Tabs carry small icons (Expenses and Admin do); keep new tabs consistent.

## 6. Done means

- [ ] UX review done, and its spec followed (or deviations stated).
- [ ] Checked **in a real browser** (vitest/jsdom computes no layout: it cannot prove widths,
      alignment, clipping or overlap, so never present green tests as proof that a layout is
      right). Check at about 390px (phone), 1100px, 1280–1512px (laptop), 1920px and 2560px. If
      the window can't resize, load the page in a same-origin `<iframe>` of that width, scaled
      down with `transform: scale()` for widths larger than the screen.
- [ ] The person's exact steps replayed **plus the paths around them** (e.g. pick → Clear → Undo →
      pick again → reload), checking both the screen and what the API returns.
- [ ] QA ran on an isolated stack (a separate compose project) with invented data — never the
      owner's real account or figures.
- [ ] Note that background browser tabs pause TanStack Query polling (`visibilityState` is
      `hidden`). A stale screen in an automated tab may be that, not a bug; confirm by
      remounting.
- [ ] Tests updated so they encode the new rule, not the old layout. A test asserting the old
      look defends the bug.
- [ ] `make lint`, `make typecheck`, `make test` green; `make gen-client` committed if a route
      or schema changed.
- [ ] Renamed a label, button, heading or option? `make test` does not run the Playwright suite:
      grep `frontend/e2e/` for the old text and run `./scripts/e2e.sh` (its own compose project),
      or CI's `e2e` job fails on it.
