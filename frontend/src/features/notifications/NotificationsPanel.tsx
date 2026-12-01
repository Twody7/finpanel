import { useId, useLayoutEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import {
  AlertTriangle,
  BellOff,
  CheckCheck,
  ListChecks,
  OctagonAlert,
  Unplug,
  X,
} from "lucide-react";
import { AppLink } from "@/app/AppLink";
import { IconButton } from "@/shared/ui/IconButton";
import { useBackdropDismiss } from "@/shared/ui/backdropDismiss";
import { useModalSlot } from "@/shared/ui/modalLayer";
import { Tooltip } from "@/shared/ui/Tooltip";
import type { Notification, NotificationTone } from "./useNotifications";

const TONE: Record<
  NotificationTone,
  { Icon: typeof AlertTriangle; colour: string }
> = {
  critical: { Icon: OctagonAlert, colour: "text-danger" },
  warning: { Icon: AlertTriangle, colour: "text-warning" },
  // The card's Disconnect button's icon.
  info: { Icon: Unplug, colour: "text-info" },
  setup: { Icon: ListChecks, colour: "text-info" },
};

/**
 * The notifications drawer, sliding in from the right over the page. A modal <dialog>, so
 * focus is held inside, Esc closes it and focus goes back to the bell. Each card links to
 * where the fix happens (following it closes the drawer); warnings and reminders can
 * be dismissed, critical problems only clear when fixed.
 */
export function NotificationsPanel({
  open,
  onClose,
  notifications,
  onDismiss,
  onDismissAll,
}: {
  open: boolean;
  onClose: () => void;
  notifications: Notification[];
  onDismiss: (key: string) => void;
  onDismissAll: () => void;
}) {
  const { t } = useTranslation();
  const ref = useRef<HTMLDialogElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const anyDismissable = notifications.some((n) => n.dismissable);

  // A layout effect, so the drawer is open before the toasts move into its slot.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (open && !el.open) {
      el.showModal();
      closeRef.current?.focus();
    }
    if (!open && el.open) el.close();
  }, [open]);
  // Outside the drawer the page is inert: the toasts render in its slot while it is open.
  const { slot, release } = useModalSlot(open);

  // A press and release on the page beside the drawer close it; a drag out of it does not.
  const backdrop = useBackdropDismiss(onClose, { outsideBox: true });

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onClose={(e) => {
        if (e.target === e.currentTarget) release();
        onClose();
      }}
      onCancel={onClose}
      {...backdrop}
      className="fixed inset-y-0 left-auto right-0 m-0 h-dvh max-h-none w-[min(400px,100vw)] max-w-none border-0 border-l border-border bg-surface p-0 text-text shadow-lg backdrop:bg-brand-navy/30 open:animate-drawer-in-right"
    >
      <div className="flex h-full flex-col">
        <div className="flex h-16 shrink-0 items-center gap-2 border-b border-border px-4">
          <h2 id={titleId} className="flex-1 text-base font-semibold">
            {t("notifications.title")}
          </h2>
          {anyDismissable && (
            <Tooltip label={t("notifications.dismissAll")}>
              <IconButton
                label={t("notifications.dismissAll")}
                title={undefined}
                onClick={onDismissAll}
                icon={<CheckCheck aria-hidden="true" className="h-4 w-4" />}
              />
            </Tooltip>
          )}
          <IconButton
            ref={closeRef}
            label={t("common.close")}
            onClick={onClose}
            icon={<X aria-hidden="true" className="h-4 w-4" />}
          />
        </div>
        {notifications.length === 0 ? (
          <div className="grid flex-1 place-items-center p-6 text-center">
            <div className="flex flex-col items-center gap-2">
              <span
                aria-hidden="true"
                className="mb-1 flex h-12 w-12 items-center justify-center rounded-full bg-surface-subtle text-text-muted"
              >
                <BellOff className="h-5 w-5" />
              </span>
              <p className="text-sm font-semibold">
                {t("notifications.emptyTitle")}
              </p>
              <p className="max-w-xs text-sm text-text-muted">
                {t("notifications.emptyBody")}
              </p>
            </div>
          </div>
        ) : (
          <ul className="flex flex-1 flex-col gap-2 overflow-y-auto p-4">
            {notifications.map((n) => {
              const { Icon, colour } = TONE[n.tone];
              return (
                <li
                  key={n.key}
                  className="relative flex gap-3 rounded-md border border-border p-3 transition-colors hover:bg-surface-subtle/60"
                >
                  <Icon
                    aria-hidden="true"
                    className={`mt-0.5 h-4 w-4 shrink-0 ${colour}`}
                  />
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5 pr-6">
                    {/* The title is the link; it stretches over the card so the whole
                        card is clickable, while the dismiss button stays separate. */}
                    <AppLink
                      to={n.to}
                      search={n.search}
                      onClick={onClose}
                      className="text-sm font-medium text-text after:absolute after:inset-0 after:rounded-md"
                    >
                      {n.title}
                    </AppLink>
                    <p className="text-xs text-text-muted">
                      {n.body}
                      {!n.dismissable && ` ${t("notifications.fixToClear")}`}
                    </p>
                  </div>
                  {n.dismissable && (
                    <IconButton
                      size="sm"
                      label={t("notifications.dismiss", { title: n.title })}
                      onClick={() => onDismiss(n.key)}
                      className="absolute right-1.5 top-1.5 z-10"
                      icon={<X aria-hidden="true" className="h-3.5 w-3.5" />}
                    />
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
      {/* Holds the toasts and the floating bubbles (LayerPortal) while this is the innermost open modal. */}
      <div ref={slot} />
    </dialog>
  );
}
