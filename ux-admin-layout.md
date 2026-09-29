# Admin panel — layout rework

UX design note. Status: ready to implement, tab by tab, one commit each.
Scope: `frontend/src/features/admin/`, plus the components its tabs mount
(`features/household/HouseholdForm.tsx`, `features/auth/TotpEnrolment.tsx`,
`features/settings/*`, `features/categories/CategoryEditor.tsx`,
`features/accounts/*`).

---

## 0. Diagnosis

The gutters are **not** a field-width problem. A previous pass bounded field widths
(`max-w-sm`, `max-w-xs`, `w-32`) and that was correct. What is wrong is that **every card
is `width: 100%` and every card holds exactly one column of content**, so a 380px column
of fields sits inside a 1240px box and the remaining 860px is card background.

The fix is therefore: *stop the card from being full width when its content is one
column*. Put a second card in the space. The field measures do not change at all.

Two secondary problems fall out of the same root:

- **Inconsistent chrome.** General / Security / Integrations use
  `rounded-lg bg-surface-muted p-4` cards. Jobs, Categories and Audit render bare on the
  page background. So the same panel reads as two different designs, and the bare tabs'
  emptiness looks like a rendering fault rather than a short page.
- **Flex-column stretch.** `Button` has no intrinsic width cap, and several containers are
  `flex flex-col` (default `align-items: stretch`). That, and nothing else, is what turns
  *Disable two-factor authentication* into a 1200px red bar. Same bug hits *Copy codes*,
  *Done*, *Enable two-factor authentication*, and *Seed defaults*.

---

## 1. The governing layout rule

> **Every admin tab body is a CSS grid of cards — `grid grid-cols-1 items-start gap-4
> xl:grid-cols-2` — and never a `flex flex-col` stack. A card declares how many grid
> columns it spans, not how wide it is. A card whose content is one column of form fields
> spans one column; a card containing a table, a toolbar, or anything with its own
> horizontal rhythm spans both (`xl:col-span-2`). Fields keep their bounded measures
> unchanged: the empty space is consumed by a neighbouring card, never by a wider input.
> Nothing in a tab sits directly on the page background — every region is a
> `rounded-lg bg-surface-muted p-4` card. Where two short cards need to stack beside one
> tall card, nest them in a `flex flex-col gap-4` inside a single grid cell rather than
> reordering the DOM, so tab order still follows reading order.**

That is the whole rule. A developer adding an eighth tab writes:

```tsx
<div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-2">
  <section className="rounded-lg bg-surface-muted p-4">…form card…</section>
  <section className="rounded-lg bg-surface-muted p-4 xl:col-span-2">…table card…</section>
</div>
```

and needs to ask nobody anything.

### Why `xl:` and not `lg:`

Tailwind breakpoints are viewport-based, and `Layout` spends 224px on the permanent
sidebar (`w-56`, permanent from `md`) plus 48px on `AdminPage`'s `p-6`:

| viewport | content width | two columns → each track |
|---|---|---|
| 1024 (`lg`) | ~750px | ~367px — too narrow for a `max-w-sm` field + label |
| 1280 (`xl`) | ~1008px | ~496px — comfortable |
| 1512 (screenshots) | ~1240px | ~612px |
| 1920 | 1280px (capped by `max-w-7xl`) | ~632px |

So the split happens at **`xl` (1280)**, not `lg`. `AdminPage`'s `max-w-7xl` cap and its
deliberate left alignment both stay exactly as they are — the comment in that file
explaining why it is not `mx-auto` is still correct.

### Card helper

Do not build a `Card` component in this pass — the codebase has no `shared/ui/Card.tsx`
and eight call sites already spell the classes out. If you want one later it is a pure
refactor. For now, the literal string is the contract:

```
rounded-lg bg-surface-muted p-4
```

---

## 2. Field measure vs. card width — the decision

**Fields never grow. Cards shrink to a grid track, and a second card fills the rest.**

The measures below are already in the code and are hereby the canon. No new ones.

| content | class | px | rationale |
|---|---|---|---|
| single-line text a human types (household name, category name) | `w-full max-w-sm` | 384 | ~45 characters; the comfortable measure for a typed value |
| long opaque machine value (API key, Application ID, secret) | `w-full max-w-xl` | 576 | a UUID App ID is 36 chars + padding; must not be truncated on sight |
| select / dropdown | `w-full max-w-xs` | 320 | the chevron needs `pr-9`; the longest option ("Portugal — pt-PT", "EUR — Euro") fits |
| number / integer (timeouts, retention days) | `w-32` | 128 | 3–5 digits; a wide number field invites a wrong unit |
| `datetime-local` | *unset* | intrinsic | the native picker sizes itself; constraining it clips the calendar button |
| PEM textarea | `w-full max-w-xl min-h-40` | 576 | unchanged |
| explanatory prose | `max-w-prose` | ~65ch | unchanged |

**The one exception**: when a field is placed inside a *sub-grid track* that is already
narrower than its cap (e.g. a `max-w-xs` select in a ~290px half-track inside a half-width
card), drop the cap to `w-full` and let the track bound it. A cap is a maximum, not a
target; two selects at 290px side by side read better than one at 320 and one orphan.

**What this explicitly forbids**: `w-full` on a bare field in a full-width card. If you
find yourself reaching for that, you have the card-span wrong.

---

## 3. Per-tab arrangements

All wireframes are at `xl` and above. Below `xl` every grid collapses to one column and
the result is visually identical to today, so the mobile/tablet rendering is a no-op.

### 3.1 General — **two columns. Highest value change in the panel.**

`GeneralTab.tsx`: `flex flex-col gap-6` → `grid grid-cols-1 items-start gap-4 xl:grid-cols-2`.

```
┌ Household ─────────────────────────┐ ┌ Menu entries ──────────────────────┐
│ Household name                     │ │ ( ●) Home       Always visible      │
│ [_______________________]  max-w-sm│ │ (● ) Expenses                       │
│                                    │ │ (● ) Transfers                      │
│ Base currency      Region (date …) │ │ (● ) Investments                    │
│ [EUR — Euro  ▾]    [Portugal ▾]    │ │ (● ) Admin      Always visible      │
│                                    │ └─────────────────────────────────────┘
│ Number format                      │
│ [1.234,56 ▾]                       │
│ The interface is English for now;… │
│                                    │
│ [Save]                             │
└────────────────────────────────────┘
```

Inside the Household card, replace `HouseholdForm`'s `flex flex-wrap items-start gap-4`
row with a sub-grid so the fields pair predictably instead of wrapping one-per-row inside a
612px track:

```tsx
// HouseholdForm.tsx — new optional prop, default preserves the wizard exactly
type Props = { …; columns?: 1 | 2 };   // GeneralTab passes columns={2}

<div className={columns === 2
  ? "grid grid-cols-1 gap-4 sm:grid-cols-2"
  : "flex flex-wrap items-start gap-4"}>
```

with name spanning both sub-columns (`sm:col-span-2`, keep `max-w-sm`), currency and
locale side by side at `w-full` (track-bounded), number format at `w-32` beneath currency,
and the locale hint spanning both at `max-w-prose`.

`columns` defaults to `1`, so `SetupWizard`'s `HouseholdStep` — the other consumer — is
untouched by this commit. Do not change the wizard in the same commit.

**Menu entries stays one toggle per row.** Do not two-column it. A vertical list of
switches is scanned down the labels; two columns makes the reader zig-zag and the "Always
visible" annotations no longer align. Its job in this layout is to *occupy the right
column*, and it does that by existing there.

Both cards get `self-start` (from the grid's `items-start`) so the shorter one does not
stretch to match.

### 3.2 Security — three cards in two columns, plus a full-width sessions table

`SecurityTab.tsx`:

```tsx
<div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-2">
  <ChangePasswordCard />                      {/* col 1, tall */}
  <div className="flex flex-col gap-4">       {/* col 2, two short cards */}
    <TwoFactorCard />
    <SessionsRetentionCard />
  </div>
  <SessionsCard className="xl:col-span-2" />  {/* full width table */}
</div>
```

```
┌ Change password ───────────────────┐ ┌ Two-factor authentication ─────────┐
│ Current password                   │ │ [Enabled]            [Disable two- │
│ [__________________👁]     max-w-sm │ │                       factor auth.]│
│ New password                       │ │ You'll be asked for a code from    │
│ [__________________👁]              │ │ your authenticator app after your  │
│ Confirm new password               │ │ password.                          │
│ [__________________👁]              │ └─────────────────────────────────────┘
│ Changing your password signs out…  │ ┌ Sessions & retention ──────────────┐
│                                    │ │ Idle (min)  Max (h)  Audit (days)  │
│ [Save]                             │ │ [ 30 ]      [ 24 ]   [ 365 ]  w-32 │
└────────────────────────────────────┘ │ [Save]                             │
                                        └─────────────────────────────────────┘
┌ Active sessions ──────────────────────────────── xl:col-span-2 ─────────────┐
│ Device            IP address     Created        Last seen        │          │
│ Chrome (current)  172.19.0.1     13/09, 01:07   28/09, 23:22     │          │
│ Safari            172.19.0.4     24/09, 23:00   27/09, 00:18     │ [Revoke] │
└─────────────────────────────────────────────────────────────────────────────┘
```

DOM order = password → 2FA → retention → sessions, which is also the tab order and the
reading order. `items-start` keeps the short right-hand cards from stretching under the
tall password card.

**The three retention integers go on one row.** `IntegrationsForm`'s non-EB branch is
`flex w-full max-w-2xl flex-col gap-3`, which stacks three 128px inputs vertically in a
612px card. Add a prop:

```tsx
type Props = { …; fieldLayout?: "stack" | "inline" };  // default "stack"
// SecurityTab passes fieldLayout="inline"
<div className={fieldLayout === "inline"
  ? "flex w-full flex-wrap items-start gap-4"
  : "flex w-full max-w-2xl flex-col gap-3"}>
```

3 × 128 + 2 × 16 = 416px — fits the track with room for the longest label.

> **Test-selector warning.** `SecurityTab.test.tsx:181-184` does
> `(await screen.findByRole("heading", {name:/sessions & retention/i})).closest("div")`
> and then queries *within* that element for the idle input and the Save button. If you
> wrap the heading in its own `<div>` inside the card, `closest("div")` resolves to that
> wrapper and the test's `findByLabelText(/idle session timeout/i)` fails. Keep the
> heading as a **direct child of the card div**, exactly as it is today. This is the only
> brittle selector in the suite; everything else is role + accessible name and survives
> any regrouping described here.

### 3.3 Two-factor authentication — the red bar

**Root cause**: `TotpEnrolment.tsx` returns `<div className="flex flex-col gap-3">` in
every branch. `align-items` defaults to `stretch`, `Button` has no width cap, so every
button in that component is as wide as the card. The red *Disable* bar, the full-width
*Copy codes*, the full-width *Done* and the full-width *Enable* are all the same bug.

**Treatment** — four parts, all with existing primitives:

1. **Size the button to its label.** Add `items-start` to every `flex flex-col` container
   in `TotpEnrolment` (4 sites). One word, fixes all four buttons. For the button that
   must sit in a `justify-between` row, use `w-fit`.
2. **Give the destructive action a state to be destructive *about*.** Today the card is a
   heading and a red bar with no statement of the current state. Replace with the
   header/action row pattern already established by `ConnectionGroup` — status left,
   actions right:

```
┌ Two-factor authentication ──────────────────────────────────────────┐
│ [Enabled]                                    [Disable two-factor …] │  ← flex items-center justify-between
│ You'll be asked for a code from your authenticator app after your   │
│ password.                                                            │  ← text-sm text-text-muted, max-w-prose
└──────────────────────────────────────────────────────────────────────┘
```

   `[Enabled]` is `<Badge tone="positive">`; the disabled state is
   `<Badge tone="neutral">Not enabled</Badge>` with the *Enable* button (primary) in the
   same right slot. No new colour tokens, no new variant.

3. **Keep `variant="danger"`, but at label width.** Disabling 2FA *is* destructive and
   already re-authenticates with a password, so it earns the red — it just must not earn
   1200 pixels of it. Do **not** demote it to a ghost/link: a quiet control for a security
   downgrade is the opposite mistake.
4. **Fix the confirm-row button order.** The reveal-on-click confirm row is currently
   `[Disable] [Cancel]`. Per the panel's convention (back/cancel left, action right) make
   it `[Cancel] [Disable]`, cancel as `variant="ghost"`. No `ConfirmDialog` here — the
   password prompt already is the confirmation, and stacking a dialog on top of a
   re-auth is friction without safety.

**New i18n keys** (`frontend/src/shared/i18n/en.json`):

```json
"security": {
  "totp": {
    "enabledBadge":  "Enabled",
    "enabledBody":   "You'll be asked for a code from your authenticator app after your password.",
    "disabledBadge": "Not enabled",
    "disabledBody":  "Add a second step to signing in: a code from an authenticator app on your phone."
  }
}
```

`security.totp.enable` ("Enable two-factor authentication") and
`security.totp.disable` ("Disable two-factor authentication") keep their exact strings —
`e2e/setup-and-login.spec.ts:…` drives
`getByRole("button", { name: /enable two-factor authentication/i })` and
`SecurityTab.test.tsx:84` drives `/enable two-factor/i`. Adding a body paragraph that also
contains the phrase does **not** affect a `getByRole("button", …)` query, and no spec uses
`getByText` for it. Safe.

### 3.4 Integrations — explanation left, action right; price providers side by side

The steady state (everything configured) should be three short cards, not three tall
essays. Today a configured Enable Banking still renders eight stacked rows.

```
┌ ⟡ Enable Banking ───────────────────────────────── xl:col-span-2 ───────────┐
│ Enable Banking connects finpanel to your  │ Application ID                  │
│ bank accounts through the PSD2 open-      │ [23184e4d-5bd2-47fd-…] max-w-xl │
│ banking APIs, so transactions and         │ [Connected to application …]    │
│ balances sync automatically. …            │ Next: connect your bank →       │
│ max-w-prose                               │                                 │
│ Open the Enable Banking control panel →   │ [Save] [Test connection]        │
├─────────────────────────────────────────────────────────────────────────────┤
│ ▸ Set up step by step        (full card width; contents max-w-prose)        │
└─────────────────────────────────────────────────────────────────────────────┘

┌ Price providers ────────────────────────────────── xl:col-span-2 ───────────┐
│ ┌ ⟡ Alpha Vantage ────────────────┐ ┌ ⟡ CoinGecko ─────────────────────┐    │
│ │ Alpha Vantage provides stock …  │ │ CoinGecko provides crypto …      │    │
│ │ Get a free Alpha Vantage key →  │ │ Create a free CoinGecko key →    │    │
│ │ ▸ Set up step by step           │ │ ▸ Set up step by step            │    │
│ │ Alpha Vantage API key (optional)│ │ CoinGecko API key (optional)     │    │
│ │ [__________________]  w-full    │ │ [__________________]             │    │
│ └─────────────────────────────────┘ └──────────────────────────────────┘    │
│ [Save] [Test connection]  [badge]                                            │
└──────────────────────────────────────────────────────────────────────────────┘
```

Two edits:

- `IntegrationsForm.tsx`, non-EB branch:
  `flex w-full max-w-2xl flex-col gap-3` → `grid w-full gap-6 xl:grid-cols-2`.
  One line, and the two price providers stop queueing vertically. The group's single
  `Save`/`Test connection` row stays at the card footer where it is — the group saves as a
  unit, so one footer is correct and per-provider buttons would be a lie.
- `EnableBankingCard.tsx`: outer becomes
  `grid gap-x-6 gap-y-3 xl:grid-cols-2` with intro + link in column 1 (`max-w-prose`),
  App ID field + Connected badge + next-step link + the group's button row in column 2,
  and the `<details>` guide moved **below both** at `xl:col-span-2`. Today the guide sits
  *between* the prose and the field, which is why the field is 300px down the card even
  when nothing needs setting up. When the guide is open it now gets the full card width for
  the certificate textarea and the callback URL — strictly better than squeezing it into a
  half track.

The guide's `<details>` stays controlled and lazily mounted exactly as it is.

### 3.5 Categories — one list, with the add/restore controls pinned beside it

The list itself stays **one column**. It is a `dnd-kit` `verticalListSortingStrategy`
sortable with keyboard arrow reordering; two columns breaks both the pointer drop targets
and the arrow-key mental model. Do not do it.

What is actually painful is that with 20+ rows, *Add category* and *3 archived categories*
live at the bottom of a ~1400px list. Move them into a sticky aside:

```
xl:grid-cols-[minmax(0,1fr)_20rem]

┌ Categories ──────────────────────────────────┐ ┌ (aside, xl:sticky top-6) ──┐
│ ⠿  Emoji  Name          Kind      Utility    │ │ Add category               │
│ ⠿  🏠     Rent          Expense ▾  ( )  [🗄 Archive] │ [🏷][New category name] │
│ ⠿  🌐     Internet      Expense ▾  ( )  [🗄 Archive] │ [Save] [Cancel]        │
│ ⠿  🎁     Gifts         Expense ▾  ( )  [🗄 Archive] │                        │
│ ⠿  ⚡     Electricity   Expense ▾  (●)  [🗄 Archive] │ Drag ⠿ to reorder, or  │
│ …                                             │ │ focus a handle and press   │
└───────────────────────────────────────────────┘ │ Space, then the arrows.    │
                                                   ├────────────────────────────┤
                                                   │ ▸ 3 archived categories    │
                                                   └────────────────────────────┘
```

Changes:

- `CategoryEditor`'s wrapper: `flex w-full max-w-3xl flex-col gap-3` → `w-full`. The
  `max-w-3xl` is the direct cause of the ~500px dead strip.
- Wrap the table in a card (`rounded-lg bg-surface-muted p-4`) — today it floats on the
  page background, which is half of why this tab looks unfinished.
- Name column already has `w-full min-w-[10rem]` and absorbs the new width; Kind, Utility
  and the Archive button become a right-aligned cluster (`text-right` on the last `<td>`
  is already there; add `whitespace-nowrap` to Kind/Utility so they do not wrap).
- The aside is a second card, `self-start xl:sticky xl:top-6`. Below `xl` it drops back
  underneath the list, i.e. exactly today's order and today's behaviour.
- The existing `categories.dragHint` string moves from a `title=` tooltip into visible
  text in the aside (keep the `title` too — it names the handle for a mouse user).
- `admin.categories.seedDefaults` / the empty case: leave it as the list card's own
  `EmptyState`-style body; it only renders with zero categories, where there is no
  crowding to solve.

No new i18n keys — `categories.add`, `categories.newName`, `categories.newEmoji`,
`categories.archivedCount`, `categories.archivedHint`, `categories.dragHint` all exist.

> `e2e/setup-and-login.spec.ts` drives this tab with
> `getByRole("row", {name:/rent/i}).getByLabel(/^name$/i)` and
> `CategoriesTab.test.tsx` with `getByRole("button", {name:/add category/i})` and
> `getByLabelText(/new category name/i)`. Moving the add form into an aside keeps every
> role and accessible name identical — both specs pass unchanged.

### 3.6 Jobs — wrap in a card; **do not fill the whitespace**

The Jobs table already uses the full width correctly. The ~300px below it is simply a
short page, and that is not a defect. `JobOut` carries only `name`, `description`,
`trigger` and `last_run` — there is no `next_run` and no duration to add without a backend
change, so any "density" added here would be invented content. Padding a short page with
made-up widgets is worse than the blank space.

One change only:

```
┌ Scheduled jobs ───────────────────────────────── xl:col-span-2 ─────────────┐
│ Jobs run in the worker's in-memory scheduler and are re-registered on every  │
│ restart. "Run now" queues a run; the worker picks it up within ten seconds.  │
│                                                                              │
│ Job                     Description                Trigger      Last run     │
│ banking.sync_accounts   Sync bank balances …       Every hour   [Success · …]│ [Run now][History]
│ …                                                                            │
└──────────────────────────────────────────────────────────────────────────────┘
```

i.e. wrap `JobsTab`'s `Table` in the standard card with an `<h3>` and one explanatory line,
so it matches every other tab's chrome. New keys:

```json
"jobs": {
  "title": "Scheduled jobs",
  "intro": "Jobs run in the worker's scheduler and are re-registered on every restart. \"Run now\" queues a run; the worker picks it up within ten seconds."
}
```

**Deliberately not done now**: replacing the History `Dialog` with an inline right-hand
run-detail pane. It is a genuinely better interaction (compare runs without modal churn)
and it is the honest way to use the width — but it would break
`JobsTab.test.tsx:94-98` (`findByRole("button", {name:/history/i})` then
`findByRole("dialog")`). Ship it as a separate, later change with its own test update, or
not at all. Ranked "nice" below.

### 3.7 Accounts — **leave it alone**

It is already the model the rest of the panel should follow: a header row with the actions
hard right, connection groups as cards, full-width tables, an archived disclosure at the
end. Its `flex flex-col gap-4` is semantically identical to `grid gap-4` with every child
spanning the single column, so converting it buys literally nothing and risks the six
`accounts.spec.ts` specs. Touch it only if a later pass extracts a `Card` component.

### 3.8 Audit — cosmetic only, lowest priority

The filter row and the table both already use the width. Two small alignments with the new
rule:

- Wrap the filter row in a card (`rounded-lg bg-surface-muted p-4`), and the table +
  pager in a second card. That removes the last two bare-on-background regions in the
  panel.
- With the filters in a card, the `mt-6` magic number on the *Clear filters* button
  (documented in a comment as label-height + gap) stays as-is; it is correct and the
  comment explains it. Do not "clean it up".

Do not two-column the filters — Action / From / To / Clear already sit on one row at every
size ≥ `sm`.

---

## 4. Vertical density — what becomes multi-column, and when it collapses

| region | columns ≥ `xl` (1280) | below `xl` |
|---|---|---|
| General tab body | 2 (Household \| Menu entries) | 1, stacked |
| Household field pairs | 2 sub-columns (`sm:grid-cols-2` inside a half card) | 1 |
| Security tab body | 2 (password \| 2FA + retention), sessions table spans 2 | 1, stacked |
| Security retention integers | 3 inline (`flex-wrap`, so it self-collapses) | wraps to 2, then 1 |
| Integrations — Enable Banking | 2 inside the card (prose \| App ID), guide spans 2 | 1 |
| Integrations — price providers | 2 (Alpha Vantage \| CoinGecko) | 1, stacked |
| Categories | list + 20rem sticky aside | aside drops below the list, sticky off |
| Jobs | 1 (table) | 1 |
| Accounts | 1 (unchanged) | 1 |
| Audit | 1 (unchanged) | 1 |

**Nothing** collapses below `xl` into anything a reader has not already seen — every
collapse target is today's layout. That is what makes this shippable tab by tab.

Responsive summary in Tailwind terms:

- `< sm` (640): the sidebar is a drawer; everything is one column; the tab strip scrolls
  horizontally (already handled by `Tabs`' `overflow-x-auto`). No change from today.
- `sm` (640): the Household sub-grid pairs currency/locale. Categories' Archive button
  regains its word (`hidden sm:inline`, already there).
- `md` (768): the sidebar becomes permanent. No layout change in the panel.
- `lg` (1024): **deliberately no change.** ~750px of content is not two usable columns.
- `xl` (1280): every two-column grid in this document turns on. This is the laptop case.
- `2xl` (1536) and above: no further change — `AdminPage`'s `max-w-7xl` caps the content
  at 1280px, so the desktop-at-1920 case is the 1280 case with margin to its right. That
  cap is already correct and should not be raised; a 1900px-wide form is not an
  improvement on a 1280px one.

---

## 5. What NOT to do

1. **Do not widen the fields.** `Household name` at 1200px, an API key at 1200px, a
   timeout at 600px — this is the failure the previous pass fixed. The gutter is closed by
   a second card, never by a longer input.
2. **Do not raise `max-w-7xl`** on `AdminPage`, and do not make it `mx-auto`. The comment
   in that file explains why left alignment is deliberate (the header's logout button is
   hard right); centring would leave the content adrift from both the sidebar and the
   header.
3. **Do not two-column the Categories list.** It is drag-sortable with keyboard arrow
   reordering; a grid breaks the drop targets and makes "move up" ambiguous.
4. **Do not two-column the Menu entries toggles.** A switch list is read down the labels.
5. **Do not invent content for the Jobs tab.** There is no `next_run` in the schema. A
   sparkline, a fake "health" tile or a run-count chart built from `JobRunOut` would be
   decoration pretending to be information.
6. **Do not split the Security cards into a left/right pair of separate `flex` columns.**
   That is the obvious way to get the heights to look right, and it reorders the DOM, so
   tab order stops matching reading order. Use the nested-flex-in-one-grid-cell pattern in
   §3.2.
7. **Do not add a `ConfirmDialog` to the 2FA disable flow.** The password re-auth is the
   confirmation.
8. **Do not "fix" the Audit `mt-6`** on Clear filters, or the `items-start` on its filter
   row — both are load-bearing and commented.
9. **Do not convert Accounts** to the grid for consistency's sake. It already conforms; a
   rewrite only risks its six e2e specs.
10. **Do not introduce container queries, a grid library, or a new colour token.** Every
    arrangement here is plain Tailwind utilities on the existing palette.
11. **Do not use `h-full` on cards to make a row's heights match.** `items-start` and
    unequal card heights are correct; a stretched card with 200px of empty background at
    the bottom recreates the exact problem this document is about, rotated 90°.

---

## 6. Ranked plan

Each item is one commit, independently shippable, in this order.

| # | change | value | risk |
|---|---|---|---|
| **1** | **`GeneralTab` → two-column grid, `HouseholdForm` gains `columns={2}`** | **Highest.** This is the tab the owner opens first, it is the emptiest, and it proves the governing rule with ~15 lines. Half the complaint disappears in one commit. | Low. `columns` defaults to 1, so the setup wizard is untouched. |
| **2** | **`TotpEnrolment`: `items-start` on all four containers + the status-badge header row** | **Highest per line.** The 1200px red bar is the single worst thing in the panel, and `items-start` is one word. Also silently fixes *Copy codes*, *Done* and *Enable*. | Low. Four new i18n keys; every e2e/unit selector is role+name and unaffected. |
| **3** | `SecurityTab` → grid with the nested right column; `IntegrationsForm` gains `fieldLayout="inline"` | High. Turns four stacked cards into a two-column panel and puts three integers on one row. | Medium — respect the `closest("div")` warning in §3.2. |
| **4** | `IntegrationsForm` non-EB branch → `xl:grid-cols-2`; `EnableBankingCard` → prose \| field with the guide below | High. Makes the configured steady state compact instead of an essay. | Low. Pure layout; `SettingField` untouched. |
| **5** | `CategoryEditor` drops `max-w-3xl`, gains a card + sticky aside for Add/Archived | Medium-high. Fixes both the 500px dead strip and the real pain (scrolling 1400px to add a category). | Low. All selectors are role + accessible name. |
| **6** | `JobsTab` wrapped in a card with a heading and one intro line | Medium. Consistency, not density. Two new i18n keys. | Very low. |
| **7** | `AuditTab` filter row and table wrapped in cards | Low. Removes the last bare-background regions. | Very low. |
| — | *Nice, not now:* Jobs History dialog → inline run-detail pane | Real interaction win, but breaks `JobsTab.test.tsx`'s `findByRole("dialog")`; needs its own spec change. | — |
| — | *Nice, not now:* extract `shared/ui/Card.tsx` once eight call sites spell the same string | Pure refactor. Do it after 1–7, not before. | — |
| — | **Not doing:** Accounts tab | It is already right. | — |

**If only one commit ships: #1.** If two: #1 and #2 — together they answer the owner's
sentence and remove the worst visual defect in the panel.
