/** The Accounts section's heading: where focus lands after something on the page is deleted. */
export const ACCOUNTS_HEADING_ID = "accounts-section-title";

/**
 * After a delete the control that was used is gone (and the browser's own focus restore points
 * at it), so focus moves to the section heading. Deferred a tick so it runs after the dialog
 * that held focus has finished closing.
 */
export function focusAccountsHeading() {
  setTimeout(() => document.getElementById(ACCOUNTS_HEADING_ID)?.focus(), 0);
}

/** A Kraken card's heading: the focus target after Disconnect (keeping it) or Replace key. */
export const krakenHeadingId = (accountId: string) =>
  `kraken-heading-${accountId}`;

/** Focus a Kraken card's heading once the dialog has closed; the section's when it is gone. */
export function focusKrakenHeading(accountId: string) {
  setTimeout(() => {
    const heading = document.getElementById(krakenHeadingId(accountId));
    if (heading) heading.focus();
    else document.getElementById(ACCOUNTS_HEADING_ID)?.focus();
  }, 0);
}
