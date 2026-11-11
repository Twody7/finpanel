import type { LucideIcon } from "lucide-react";

/** 20px in a legend, 40px in a donut's centre: the logos' own circles. */
const BOX = { xs: "size-5", lg: "size-10" } as const;

/**
 * A round icon badge, the logos' circle: a slice's mark in a donut's legend and centre, and
 * the holdings' group headings. `tint` is its slice's 20% tint (`CHART_TINT`) with the icon in
 * the body text; without one, neutral (a slice of several things, Unknown, Debts). The icon
 * never takes the chart colour: amber and teal on their own tint fall under 3:1 in the light
 * theme. Decorative: the name beside it says what it is.
 */
export function IconBadge({
  icon: Icon,
  tint,
  size,
  ...rest
}: {
  icon: LucideIcon;
  tint?: string;
  size: "xs" | "lg";
} & { "data-group"?: string }) {
  return (
    <span
      aria-hidden="true"
      {...rest}
      className={`inline-flex shrink-0 items-center justify-center rounded-full ${BOX[size]} ${
        tint ? `${tint} text-text` : "bg-border text-text-muted"
      }`}
    >
      <Icon
        aria-hidden="true"
        strokeWidth={2}
        className={size === "xs" ? "h-3 w-3" : "h-5 w-5"}
      />
    </span>
  );
}
