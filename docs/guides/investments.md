# Investments

The Investments page keeps what you hold (ETFs, stocks, funds and coins), prices it on its own and values it in your household's currency every day. "Investments" here means the holdings only. Cash waiting at a broker or on a crypto exchange is the balance of a manual account (or, at Kraken, of its account, synced from Kraken): it counts in Cash available on the Dashboard, never in what your investments are worth.

You can start in three ways: record each holding with **Trade**, bring in your positions and their history once from an XTB or DEGIRO export (see [Start from a broker's export](#start-from-a-brokers-export)), or connect Kraken, whose coins then stay up to date on their own (see [Kraken](#kraken)).

## What the page shows

- **Worth today**: your holdings at their latest prices, across every account that holds them. A holding with no price yet, or in a currency with no exchange rate yet, isn't counted, and the ⓘ beside the figure names it.
- **Last 30 days** and **Since January**: how that worth changed. The amount includes what you put in or took out; the ▲/▼ % beside it is the market's part alone, and hovering it shows what you put in. A holding with no price on the first day of the period is left out of the change, and the ⓘ says how many. finpanel writes each day's value at 23:30 UTC, so a new page says "Ready tomorrow" until it has a first one, and "From 24 Oct" (say) when its history starts later than the period does.
- **Split**: how the worth divides by kind, by sector and by holding. By sector appears once finpanel knows your holdings' sectors (see [Sectors](#sectors)).
- **Holdings**, grouped by kind: each with its logo, units, price and value. The % beside a price is that day's move. Click a column header to order them by name, units, price or value. A holding you sold entirely stays listed as **Sold out** for 30 days after its last entry, so you can still correct a mistaken sale.
- **Updated at** shows when the newest price arrived, then, with Kraken connected, when Kraken last synced. **↻ Refresh prices** asks the sources (and Kraken) again straight away; after a refresh, it waits five minutes before the next.

The Dashboard's **Investments** tile shows the same worth and its last 30 days.

## Record a trade

finpanel needs an account to hold the units. Add it once in **Admin → Accounts → Add manually**:

- **Cash at a broker** for a broker, or **Cash on a crypto exchange** for an exchange. Its balance is the money there that isn't invested yet.
- **Crypto wallet** for coins you keep yourself, on a hardware or app wallet. It holds coins only, never money: it has no balance, and its line on Accounts shows what its coins are worth.
- **Something else** for anything else that holds units but no money.

Then choose **Trade** on the Investments page:

1. Choose **Buy** or **Sell**.
2. Search by name, ticker or ISIN (they're all on your broker's statement), and pick the market you bought on: its price is the one finpanel follows. Coins are in the same search.
3. Enter the units, the date, and, if you know them, the price per unit and the fees. Pick the account it was **Bought at** or **Sold from** when you hold it in more than one.

With a price, a buy takes its cost and fees off the account's cash, and a sale puts the proceeds back; the dialog shows the cash before and after. Without a price, the cash stays as it is. This happens only in a **Cash at a broker** or **Cash on a crypto exchange** account: a wallet or any other account holds the units, never the money.

Each holding also has **Buy** and **Sell** on its row. Click a holding (or its name) for its details; ✏️ there edits its units: set the total, or add or take off units, with a note (for a staking reward, a move to a hardware wallet, or a broker's correction). Under **⋯**:

- **History**: every entry of that holding. Delete one there, and **Undo** puts it back, its cash move included.

A holding that has no price yet says when finpanel tries again, with **Change market** to follow another listing of the same fund or share instead, history included.

finpanel never lets the units in an account go below zero on any day: a sale, a delete or an edit that would do so is refused.

A trade dated in the past is fine: finpanel works out the daily values again from that day. If you've already closed that month, or a later one, in the Monthly plan, their investments figures are worked out again too.

### In the monthly routine

Step 5 of the routine is buying with what the Monthly plan sent to your investing accounts. When the plan's checklist matches a transfer into a **Cash at a broker** or **Cash on a crypto exchange** account, it adds the amount to that account's balance on its own. Record your buys with Trade afterwards and the cash comes back down.

## Prices, exchange rates and logos

- **ETFs, stocks and funds** are priced by Yahoo Finance, or by Alpha Vantage while its daily allowance lasts if you add its key. finpanel asks for them at 08:10, 12:10, 16:10 and 20:10 UTC on weekdays.
- **Coins** are priced by CoinGecko every hour.
- **Exchange rates** come from the European Central Bank's public files, once a day at 16:10 UTC.
- If your computer was asleep at one of those times, finpanel asks as soon as it's awake again.
- A price is **out of date** after 4 days (6 hours for a coin). It still counts, and the page says which ones.

Both keys are optional, in **Admin → Integrations → Price providers**, each with its own short guide there. A free [Alpha Vantage key](https://www.alphavantage.co/support/#api-key) allows 25 requests a day. A free [CoinGecko Demo key](https://www.coingecko.com/en/api/pricing) raises CoinGecko's limits.

finpanel fetches each listing's logo once and keeps it, so your browser never contacts anyone else for it: from CoinGecko for a coin, and from Financial Modeling Prep for the rest. To stop that, turn off **Fetch logos for your holdings** in the same card. The logos already kept stay, and the others show a letter instead.

### Sectors

finpanel asks Yahoo Finance which sector each stock is in and how each ETF or fund spreads across sectors: when you add a listing, then again each month for funds and each quarter for stocks. A fund's bonds, cash and anything else that isn't shares show as **Bonds and cash**; every coin is **Crypto**; a holding Yahoo has nothing on yet is **Unknown**, and finpanel looks again the next month. Yahoo receives each listing's ticker, and gives finpanel a session cookie to ask with; nothing else. To stop it, turn off **Look up sectors for your holdings** in the same card: nothing more is asked and the By sector donut goes away.

What each source receives: the tickers (or a coin's CoinGecko id) of the listings you pick or hold (for their prices and, at Yahoo Finance, their sectors), what you type in Trade's search, and in Change market's, which starts from the holding's ISIN or name and sends it when it opens (both go to Yahoo Finance and CoinGecko), and, when you import a broker's export, what the end of [Start from a broker's export](#start-from-a-brokers-export) lists (Yahoo Finance only); and, if you connect Kraken, the code of each coin held there that finpanel doesn't know yet (CoinGecko), while Kraken receives one signed request for your balances at each sync (see the [Kraken guide](kraken.md#whats-sent)). Never your units, amounts or accounts. The README's [Your data stays with you](../../README.md#your-data-stays-with-you) lists every connection finpanel makes.

## Kraken

Coins at Kraken don't need Trade: connect Kraken with a read-only key in **Admin → Integrations → Kraken**, and its coins and cash sync on their own. A holding held only at Kraken has no Buy or Sell, since its units come from Kraken; a coin you also hold elsewhere keeps them, for the units you entered. The [Kraken guide](kraken.md) shows how to make the key and what finpanel does with it.

## Children's savings

finpanel can keep what you put aside for your children apart from your own: on a page of their own, outside your totals.

- **Turn it on** in **Admin → General → Children's savings**, and add each child's name. The setup wizard's Household step offers the same switch ("Track children's savings separately"), off unless you turn it on.
- **Their page**, **Children** in the menu (**Child** when there's one), has a tab per child: what their holdings are worth, how that changed, the split, their recent activity, their holdings and the accounts in their name. Nothing of theirs shows on the Dashboard or the Investments page, and nothing of yours on theirs.
- **Buying for a child**: on the Investments page, a buy has a **For** field per child, for the units that are theirs; the rest are yours. On a child's own page, **Trade** records everything for that child.
- **An account in a child's name**: in **Admin → Accounts**, open the account's **Manage** and set **Belongs to**. Everything in it is then theirs, and its cash counts on their page only, not in your Cash available.
- **Removing a child** in Admin → General moves their holdings and accounts back to the household. Children's savings can't be turned off while a child still holds something.

## Net worth

The **Net worth** page adds up what the household has, in your household's currency, as two figures:

- **Liquid**: the cash in every account (bank and manual accounts, cash at a broker or on an exchange included), your investments, and the assets that count as liquid.
- **Total**: Liquid, plus everything else you own, minus your debts.

Each figure shows how it changed since the last month end and since 31 December, as an amount and as a percentage of where it stood then (no percentage when it stood at zero or below). Hide amounts blurs the amounts and leaves the percentages. The Dashboard leads with the Total, with Liquid beneath it.

**Assets and debts** holds what no bank tracks: a home, a car, a loan, a mortgage.

- **Add**: choose **Asset** or **Debt**, the kind, a name, the date you bought or borrowed it, what it was worth (or what you owed) on that date, and its currency. Switch on **Counts as liquid** for something you could sell quickly.
- **Update value** (**Update amount** for a debt) records a newer figure, dated today unless you pick an earlier day. finpanel never values anything for you: a figure stays as you entered it until you update it.
- Click an item for its details and values; ✏️ there renames it, or changes its kind or whether it counts as liquid. Under **⋯**: **Value history** lists every figure, to correct or delete one. **Delete** removes it and its values from every month, closed ones too.

**History** charts Total and Liquid at each month end, then today. It starts at the first month end with an account balance or an investments value in finpanel. A month you've closed in the Monthly plan uses the balances and the investments value kept at its close. Assets and debts always use their figure on that day, so adding a car you forgot, or correcting a value, changes the months it belongs to.

Amounts in another currency are converted at the European Central Bank's rate for the day. An account or a thing in a currency with no rate isn't counted, and the ⓘ after **Total** names it. Children's accounts and units never count.

In the monthly routine, this is the last step: once the month is closed, update the values of the assets and debts that changed.

## Start from a broker's export

If you already invest with XTB or DEGIRO, you can bring in your positions and their trades once, instead of typing them. Choose **Import** on the Investments page (under **Trade** while the page is empty, beside it in the Holdings card afterwards), then the broker, the account and the files.

The brokers' menus follow the language you've set there and change from time to time, so look for the closest match. The names below are in English, with the Portuguese ones in parentheses where the screenshots show them.

### From XTB

You export XTB's account history report from xStation 5, the web platform.

1. At the bottom of xStation, open the **Account history** tab (Histórico da conta). Its toolbar has Closed positions, Cash operations and Orders, the date filters, and an **Export** button (Exportar) on the right.

   ![xStation's Account history tab, with the Export button at the right end of the toolbar.](../../frontend/public/guide/brokers/xtb-01-account-history.webp)

2. Export opens **History reports** (Relatórios de histórico): the reports already generated, each with its account, From and To dates and a download icon, and a **New report** button (Novo relatório).

   ![XTB's History reports list, with the New report button.](../../frontend/public/guide/brokers/xtb-02-history-reports.webp)

3. Choose **New report**. Set **From** (De) to a date before your first purchase that you still hold, such as the day you opened the account, and **To** (Para) to today. Keep your account ticked and press **Generate** (Gerar).

   ![XTB's New report form, with the From and To dates, the account ticked and the Generate button.](../../frontend/public/guide/brokers/xtb-03-new-report.webp)

4. The report appears in the list. Download it with its download icon. It arrives as a `.zip` holding one Excel file: give finpanel the `.zip` as it is, or the `.xlsx` inside.

Only open positions are imported, so the From date must reach back to the oldest lot you still hold.

- finpanel reads the report's open positions, with each one's buys, and the cash.
- A position you've already sold entirely isn't among the open positions, so it isn't imported.
- Lines that aren't ETFs or shares (CFDs, for example) are skipped, and the review lists them.
- XTB's prices are read in the currency of the listing you choose: pick the market you bought on, or History shows those prices in the wrong currency (your units, worth and cash aren't affected).

### From DEGIRO

On DEGIRO's website (web trader), export two files as CSV, both on the same day so the units match.

1. Open **Portfolio** (Carteira) in the left menu. The download icon at the top right of the positions table opens **Export** (Exportar), with a date (today) and the choices Print, XLS, CSV and PDF. Choose **CSV**. This is **Portfolio.csv**.

   ![DEGIRO's Portfolio page, with the download icon at the top right of the positions table.](../../frontend/public/guide/brokers/degiro-01-portfolio-export.webp)

   ![DEGIRO's Export dialog, with today's date and the Print, XLS, CSV and PDF choices.](../../frontend/public/guide/brokers/degiro-02-export-dialog.webp)

2. Open **Inbox**, then **Transactions** (Inbox, Transações): the history of your products' transactions.

   ![DEGIRO's Inbox with the Transactions page open.](../../frontend/public/guide/brokers/degiro-03-inbox-transactions.webp)

3. Set **Start date** (Data de início) to before your first trade and **End date** (Data final) to today. Leave **Aggregate orders** (Agregar ordens) off. Then choose the download icon at the right and **CSV**; the export dialog looks like the portfolio one, with the date range instead of a date. This is **Transactions.csv**.

   ![DEGIRO's Transactions page, with the start and end dates set and Aggregate orders off.](../../frontend/public/guide/brokers/degiro-04-transactions-dates.webp)

Only the products in Portfolio.csv become holdings, each with all its trades from Transactions.csv. The cash comes from Portfolio.csv.

### The account

An import goes into a **Cash at a broker** account: pick one you have, or **New account** (it's created only when you save). A re-import must go into the same account to find what it brought in before.

### The review

Before anything is saved, the review shows each holding with the listing finpanel found for it, its lots (each buy, sale or unit edit, with its date, price and fees) and the units you'll hold.

- **Choose** a listing when finpanel found none or several, or **Change** the one it picked. **Skip** leaves a holding out. Two holdings can't point at the same listing. On a listing you chose yourself in an account you already have, what that account already holds and the starting units are worked out when you save.
- **Starting units**: when the broker shows more units than the trades in the file add up to (trades before the file's dates, a transfer in), finpanel adds the difference as starting units, dated the holding's earliest trade (or the file's first day when it has none). When it shows fewer, the difference is a unit edit dated the file's last day.
- **Cash**: the broker's cash, before → after. **Set cash** puts the account's balance at the statement's figure; turn it off to keep the balance you have. The statement's currency must be the account's.
- **For**: while children's savings is on and the account is the household's, each lot can be a child's (**All lots for** sets them all). In an account in a child's name, everything is that child's. Starting units belong to the account's owner, so in a household account the units held before the statement stay the household's, and a sale marked as a child's that needs them is refused. A unit edit taking units is the household's when it holds them, else the one child's whose lots do; when finpanel can't tell whose, the import is refused and says so.

**Save** writes everything at once, then fetches the new listings' prices straight away ("Getting prices") and their logos.

### Afterwards

- **Re-importing is safe.** Every trade keeps the broker's own ID, and the next import of the same account leaves those alone ("3 already imported"), so a newer export adds only the new trades. The broker's units are compared with what the account held on the file's last day, so an older export takes nothing away. Set cash starts off when everything in the file is already imported, so an older export doesn't roll your cash back unless you turn it on.
- **Trades you recorded with Trade** aren't brought in twice: a trade in the file with the same date, units and owner as one you recorded is taken as that one ("already imported"), and keeps the price you entered. Use the broker's own trade date when you record a trade with **Trade**, so the import recognises it. The review reads each new trade as the household's, so one you recorded for a child is matched when you set its **For** to that child.
- **Sales at XTB.** XTB's report lists the buys behind your open positions only, so units you've sold there since your last import come off as a unit edit, dated the report's last day and without a price. Record the sale with **Sell** before importing to keep its price.
- **Closed months.** finpanel works out the daily values again from the earliest imported trade, up to a year back. Months you've already closed in the Monthly plan from then on get their investments figure worked out again from those values.
- **History** shows imported entries as "From XTB's report" or "From DEGIRO's export", and you can delete them there like any other. (Kraken's entries say "From Kraken", and change only at Kraken.)

What's sent: the files are read in memory and never kept. To find each holding's listing, finpanel may send Yahoo Finance that line's ISIN, ticker and name, then each result's ticker to look up its currency, unless you already have that listing. A search you type under **Another listing** in the review goes to Yahoo Finance only, the same way. Nothing from an import goes to CoinGecko. Units, amounts and cash stay with you. Each file can be up to 5 MB, with up to 200 holdings and 2,000 lots, and finpanel takes 20 uploads and saves an hour.

## Backups

Investments, prices, exchange rates, logos and children's savings are all in every backup. See the [backups guide](backups.md).
