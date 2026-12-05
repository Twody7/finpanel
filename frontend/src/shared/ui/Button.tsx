import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from "react";

type Variant =
  "primary" | "secondary" | "danger" | "danger-outline" | "buy" | "sell";
type Size = "sm" | "md" | "lg";

type Props = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: Variant;
  size?: Size;
  loading?: boolean;
  /** An icon before the label; it is decorative, the label names the button. */
  icon?: ReactNode;
};

// Brand Kit v2: primary is the one blue action in a context; secondary sits on the surface
// with a strong border so it reads on a card and on the page alike; danger only for an action
// that destroys something. Green is never a button. Owner exceptions on Investments: `buy`
// and `sell`, below (green, and red on an action that destroys nothing; CLAUDE.md). There is
// no borderless variant: anything that acts looks like a button
// (src/styles/noTextButtons.test.ts).
const variants: Record<Variant, string> = {
  primary: "bg-primary text-on-primary hover:bg-primary-hover",
  secondary:
    "border border-border-strong bg-surface text-text hover:border-input hover:bg-surface-subtle",
  danger: "bg-danger text-on-danger hover:bg-danger/90",
  // A destructive action that is available but not the point of the moment (Regenerate next
  // to Copy): the secondary shape with danger text, so the filled red doesn't compete.
  "danger-outline":
    "border border-border-strong bg-surface text-danger hover:border-danger/60 hover:bg-danger/[0.06]",
  // Investments' Buy and Sell only: the owner asked for a light green and red outline
  // (Ruling 44), an exception to "green is never a button". Text stays the body colour.
  // Named for the trade, so they don't spread as generic green buttons (Button.test.tsx).
  buy: "border border-success/60 bg-surface text-text hover:border-success hover:bg-success/[0.06]",
  sell: "border border-danger/50 bg-surface text-text hover:border-danger hover:bg-danger/[0.06]",
};

const sizes: Record<Size, string> = {
  // 40px is the kit's default control height; 32px is for dense rows and toolbars.
  md: "min-h-10 px-4 text-sm",
  sm: "min-h-8 px-3 text-sm",
  // 48px: a page's one headline action (Home's Sync).
  lg: "min-h-12 px-6 text-base",
};

/** The same look on something that is not a <button> (a router link styled as an action). */
export function buttonClass(variant: Variant = "primary", size: Size = "md") {
  return `inline-flex items-center justify-center gap-2 rounded-md font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-55 aria-disabled:cursor-not-allowed aria-disabled:opacity-55 ${sizes[size]} ${variants[variant]}`;
}

export const Button = forwardRef<HTMLButtonElement, Props>(function Button(
  {
    // Buttons submit forms by default in HTML; almost none of ours should, so opt in explicitly.
    type = "button",
    variant = "primary",
    size = "md",
    loading,
    icon,
    className = "",
    children,
    disabled,
    ...rest
  },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      className={`${buttonClass(variant, size)} ${className}`}
      disabled={disabled || loading}
      aria-busy={loading}
      {...rest}
    >
      {loading ? <Spinner /> : icon}
      {children}
    </button>
  );
});

/** Hand-written so loading doesn't pull in an icon dependency; aria-hidden because `aria-busy`
 * on the button already conveys the state to assistive tech. */
export function Spinner({ className = "h-4 w-4" }: { className?: string }) {
  return (
    <svg
      aria-hidden="true"
      className={`animate-spin ${className}`}
      viewBox="0 0 24 24"
      fill="none"
    >
      <circle
        className="opacity-25"
        cx="12"
        cy="12"
        r="10"
        stroke="currentColor"
        strokeWidth="4"
      />
      <path
        className="opacity-75"
        fill="currentColor"
        d="M4 12a8 8 0 0 1 8-8V0C5.373 0 0 5.373 0 12h4Z"
      />
    </svg>
  );
}
