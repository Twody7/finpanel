# Utilities

The Utilities page keeps what a household uses and what it costs, month by month: how much you consumed (in kWh, m³, litres, whatever the bill uses), what you paid for it, and the price per unit that comes out. It shows whether your use is rising or falling and whether what you pay for each unit has moved. Reading the figure off the bill is up to you; finpanel does the rest.

## What a utility is

A utility is an expense category you mark as one. There's nothing built in for electricity, water or gas: you choose which of your categories to track, and the unit each is measured in.

1. Open **Admin → Categories**.
2. On an expense category, switch **Utility** on. Income categories can't be utilities.
3. Type its **unit** beside the switch: any short text, like `kWh`, `m³`, `L` or `bags`. It's the unit on the bill.

Each utility gets a tab on the Utilities page, with the category's emoji and name. Until a utility has a unit, its tab shows only what it costs, with a link to add one. Switching Utility off or archiving the category hides its tab but keeps its readings; the unit is kept too, so switching Utility back on restores it.

## Type a reading

Pick a tab and a year. The table has a column for each month and three rows:

- **Used** is yours to type. Enter the month's consumption as the bill states it, in the unit shown, with up to four decimals. Press Enter or click away to save it; clear the box to remove it. Zero is a reading too. Months still to come can't be filled in.
- **Paid** and **Per unit** fill in on their own.

A reading belongs to the month the bill's cost counts in, not the days the bill covers. If your payment is paid late and a rule or a manual choice moves it to another month (see [Rules](../../README.md#rules)), type the reading in that same month.

The Total and Average columns follow the year. The summary above the table shows one month's Used and Per unit, each with its change against the previous month, the same month last year and the average of the last twelve months, as ▲, ▼ or =. Changes are shown without colour: using more isn't always bad. Pick a month in the table to move the summary to it. A chart follows the year's Used.

## Where Paid comes from

Paid is never typed. It's what Expenses shows for that category in that month, so the two always agree:

- For a month you imported into Expenses from a spreadsheet, it's that import's total.
- Otherwise, it's the entries sorted into the category for that month, bank or added by hand.
- Where Expenses has nothing for a month, the amount from a spreadsheet you imported here fills in, marked "from your sheet". It never appears in Expenses, the Monthly plan or the Dashboard.

A Paid from Expenses links to exactly the entries it adds up. **Per unit** is Paid divided by Used, shown to four decimals, and only appears when a month has both. Hide amounts masks Paid and Per unit and leaves Used visible.

## Import a year's workbook

If you already keep a workbook per year, **Import** in the table's header brings it in. It reads the same files as the [spreadsheet import](../../README.md#spreadsheet-import) in Expenses (xlsx or csv, up to 5 MB).

1. Upload the file and say which year it holds: this year or last year. One year per file.
2. For each utility, choose the sheet that holds it, or **Not in this file**, then which row is **Used** and which is **Paid** (either can be left out). Two utilities can share a sheet.
3. Match its columns to months. Leave the Average and Total columns unmatched.
4. Review what will be written. It names the readings you typed that the import would replace.

An empty cell never clears anything, so a wrong value is removed by clearing it on the page. Importing a corrected file again overwrites the same months. A utility needs a unit before its Used row can come in: if it has none, the import asks for it in place.
