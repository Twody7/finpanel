import logoLight from "@/assets/brand/finpanel-logo-horizontal.svg";
import logoDark from "@/assets/brand/finpanel-logo-horizontal-dark.svg";
import mark from "@/assets/brand/finpanel-mark-color.svg";

/**
 * The supplied Brand Kit v2 artwork, never redrawn: the horizontal logo where there is room
 * (its dark-surface variant in the dark theme) and the colour mark where there is not. Both
 * horizontal files are rendered and CSS shows the one for the active theme, so "follow the
 * OS" needs no JavaScript. Height only: the files keep their own proportions and clear space.
 */
export function Logo({
  variant = "horizontal",
  className = "h-10",
  alt = "finpanel",
}: {
  variant?: "horizontal" | "mark";
  className?: string;
  /** "" when another copy of the logo beside it already names the link. */
  alt?: string;
}) {
  if (variant === "mark") {
    return <img src={mark} alt={alt} className={`w-auto ${className}`} />;
  }
  return (
    <>
      <img
        src={logoLight}
        alt={alt}
        className={`w-auto dark:hidden ${className}`}
      />
      <img
        src={logoDark}
        alt={alt}
        className={`hidden w-auto dark:block ${className}`}
      />
    </>
  );
}
