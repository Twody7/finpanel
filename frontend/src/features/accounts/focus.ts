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
