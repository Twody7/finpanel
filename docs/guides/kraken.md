# Kraken

finpanel can keep the coins and the cash you hold at Kraken up to date on its own. It connects with a **read-only key**: one that can only read your balances, so it can't trade, withdraw or change anything on your Kraken account. It takes about five minutes, once.

> Kraken sometimes moves its settings: if a menu below isn't where this guide says, look for **API** in your account's settings.

## Create a read-only key

On Kraken's website ([pro.kraken.com](https://pro.kraken.com)), signed in to your account:

1. Click the profile icon (top right), then **Settings**, then the **Connections & API** tab. Under **Spot trading API**, choose **Create API key**.

   ![Kraken's Settings on the Connections & API tab, with the Create API key button under Spot trading API.](../../frontend/public/guide/kraken/kraken-01-connections-api.webp)

2. Give the key a name (finpanel, say). Under **Funds permissions**, tick **Query**, and nothing else. Leave every other permission (deposits, withdrawals, earn, orders and trades, data) and every option below them off: finpanel only reads your balances, and a key that can do more would be a risk with no use.

   ![Kraken's Add API key form: the Name field and the permissions, with Query first under Funds permissions.](../../frontend/public/guide/kraken/kraken-02-add-api-key.webp)

3. Choose **Generate key**, at the bottom of the form.

   ![The bottom of Kraken's Add API key form, with its options off and the Generate key button.](../../frontend/public/guide/kraken/kraken-03-generate-key.webp)

4. Kraken shows the key in two parts: the **API Key** and the **Private Key**. Copy both into finpanel straight away (next section). Kraken shows the private key **once**: if you close the page before copying it, delete that key and create a new one.

finpanel shows the same steps on its **Kraken** card (**Admin → Integrations**), under **Set up Kraken: step by step**, which opens beside the page.

## Connect it in finpanel

1. Go to **Admin → Integrations → Kraken**. (On a new Investments page with nothing held yet, **Connect Kraken** takes you there.) If a key is there already, choose **Add another key**.
2. Paste the **API key** and the **Private key**, then choose **Connect**.

finpanel asks Kraken for your balances once to check the key, then stores it encrypted. It's never shown again, not even to you. The key shows as a line on the Kraken card, and the new account, called **Kraken**, appears on **Admin → Accounts** like a bank account: **Open in Accounts**, on the message that confirms the connection, opens its settings, where you can rename it and give it a role in the Monthly plan. Its coins and cash arrive with its first sync, a few seconds later. Its currency is your household's when your Kraken account holds that currency, even at zero; otherwise the one you hold most of.

If you already have a Kraken account in finpanel (connected, disconnected or archived), finpanel can't always tell whether a new key is for that same Kraken account: its coins may have moved since its last sync. Then the form asks, keeping what you pasted:

- **Replace key on {name}** or **Connect {name} again**: the key is for that account. It goes on it, with its coins and their history kept.
- **It's another Kraken account**: a second Kraken login of yours. finpanel connects it as a new account.

A key that is exactly one of your accounts' (the same key, or the very same coins) is refused instead: its coins would count twice.

If Kraken refuses the key, the form says why and what to do:

- **Kraken refused the key**: the key is wrong or was deleted. Create a new one with only Funds › Query ticked and paste both parts again.
- **This key can't query funds**: tick Funds › Query for that key on Kraken (and nothing else), then choose Connect again. The parts you pasted are kept, since Kraken won't show the private key again.
- **Kraken isn't answering** or **is limiting requests**: try again in a few minutes.

## What finpanel does with it

- **Coins** become holdings on the Investments page, priced by CoinGecko like any coin. Kraken's staked and earning balances of a coin count as that coin. A coin no price source knows is listed by its code, says "No price source", and isn't counted in your worth.
- **Cash** (euros, dollars and the like) is the Kraken account's balance in Admin → Accounts, converted to the account's currency at the day's European Central Bank rate. It counts in Cash available on the Dashboard, never in what your investments are worth. A currency with no rate yet is left out, and the balance keeps its last full figure until it has one; ⓘ on the row says so.
- The Kraken account never shows in **Expenses**, and takes no entries added by hand: everything in it comes from Kraken.
- Kraken is asked again **every six hours**, with **Sync all** in Admin → Accounts, and with **↻** on the Investments page, which refreshes prices and Kraken together.
- When a sync fails, its row in Admin → Accounts has **Sync** to try again now. When Kraken didn't answer, finpanel also tries again on its own, 10, 25 and 45 minutes later: the row says **Retrying** and when the next try is.
- Kraken's units come **only from Kraken**. A holding held only at Kraken has no Buy or Sell; trade on Kraken and finpanel follows. Its **History** marks Kraken's entries "From Kraken", and they change only at Kraken. Trade never offers the Kraken account.
- In the Monthly plan, a Kraken account with the Investing or Savings role can say what transfers to it look like (Admin → Monthly plan), so the checklist ticks the transfer when the money leaves your bank.

## When something goes wrong

- **Key refused**: Kraken stopped accepting the key (deleted, or its permissions changed). Its line on **Admin → Integrations → Kraken** says so, with **Replace key**; the Kraken card in Admin → Accounts, the notification bell and the Investments page point there too. Replace key keeps the account, its coins and their history. Until then, finpanel stops asking Kraken with that key, and your coins stay at their last synced units.
- **Rate-limited** or **Failed**: the row says so, and the next sync tries again. ⓘ on a failed row says what was left out.

## Disconnect

Each key's line in **Admin → Integrations → Kraken** shows **Replace key** (or **Connect again**), and keeps its other actions in its **⋯** menu: **Disconnect**, **Archive** and **Delete**. **Disconnect** asks what to do with the account:

- **Keep the account and its coins** (the default): finpanel forgets the key. The account stops updating and its coins stay counted at their last units. **Connect again** on the same line puts a new key on that account.
- **Delete the account and its coins**: the account, its coins, their history and its cash go too. finpanel lists what will be deleted and asks you to type the account's name first.

**Delete**, in the **⋯** menu, deletes the account with the same check. **Admin → Accounts**, ⚙ on the account's row, then **Delete**, does the same.

Either way, delete the key on Kraken as well: the profile icon (top right) → **Settings** → **Connections & API**.

## Archive

**Archive**, in the line's **⋯** menu (or **Admin → Accounts**, ⚙ on the account's row, then **Archive**), keeps the account, its coins and their history, and finpanel forgets its key: delete it on Kraken too. Archived Kraken accounts are listed under **Archived**, at the bottom of the Kraken card, each with **Restore**, and **Delete** (and **Disconnect**, if it still holds a key) in its **⋯** menu. A restored account comes back disconnected: **Connect again** on its line puts a key on it.

## What's sent

- **To Kraken**: one request for your balances at each sync, signed with your key. finpanel stores the balances Kraken sends back. Nothing else; the key can't do more.
- **To CoinGecko**: the code of a coin finpanel doesn't know yet, to find which coin it is. Never your units or amounts.

finpanel takes 10 tries an hour at connecting or replacing a key.

See also the [investments guide](investments.md).
