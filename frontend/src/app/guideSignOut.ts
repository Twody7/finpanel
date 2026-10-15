/** Sent when the person signs out: the next sign-in in this tab starts with the guide closed. */
export const GUIDE_SIGN_OUT_EVENT = "finpanel:guide-sign-out";

/**
 * Closes the guide when the person signs out, keeping the guide and its step (and the
 * guide's own progress) for the next time it is opened. A module of its own, so signing out
 * doesn't import the guide.
 */
export function closeGuideOnSignOut() {
  window.dispatchEvent(new Event(GUIDE_SIGN_OUT_EVENT));
}
