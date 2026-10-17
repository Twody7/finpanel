import type { Config } from "tailwindcss";

/** A colour from src/styles/tokens.css that still honours opacity modifiers (`bg-primary/10`). */
const token = (name: string) => `rgb(var(--${name}) / <alpha-value>)`;

// Brand Kit v2's semantic tokens. Components use these names, never raw hex: see
// src/styles/tokens.css for the values and src/styles/tokens.test.ts for the guard.
const colors = {
  background: token("background"),
  surface: token("surface"),
  "surface-subtle": token("surface-subtle"),
  text: token("text"),
  "text-muted": token("text-muted"),
  border: token("border"),
  "border-strong": token("border-strong"),
  // An outline that has to identify a control on its own (an empty text field): 3:1.
  input: "rgb(var(--text-muted) / 0.75)",
  primary: {
    DEFAULT: token("primary"),
    hover: token("primary-hover"),
    subtle: token("primary-subtle"),
    "subtle-text": token("primary-subtle-text"),
  },
  focus: token("focus"),
  "focus-ring": token("focus-ring"),
  success: token("success"),
  warning: token("warning"),
  danger: token("danger"),
  info: token("info"),
  // Foreground for text sitting ON a filled primary/danger surface.
  "on-primary": token("on-primary"),
  "on-danger": token("on-danger"),
  brand: {
    navy: token("brand-navy"),
    blue: token("brand-blue"),
    cyan: token("brand-cyan"),
    teal: token("brand-teal"),
    green: token("brand-green"),
  },
  chart: {
    1: token("chart-1"),
    2: token("chart-2"),
    3: token("chart-3"),
    4: token("chart-4"),
    5: token("chart-5"),
    6: token("chart-6"),
    other: token("chart-other"),
  },
};

export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  // `dark:` follows the same rule as tokens.css: an explicit choice, else the OS preference.
  darkMode: [
    "variant",
    [
      '&:is([data-theme="dark"] *)',
      '@media (prefers-color-scheme: dark) { &:not([data-theme="light"] *) }',
    ],
  ],
  theme: {
    extend: {
      colors,
      // The kit's success and warning are too light to read as text on white, so text in
      // those tones takes the AA step defined beside them (tokens.css explains the numbers).
      // Fills, borders and icons keep the kit value.
      textColor: {
        success: token("success-text"),
        warning: token("warning-text"),
      },
      fontFamily: {
        sans: [
          '"Inter Variable"',
          "Inter",
          "ui-sans-serif",
          "system-ui",
          "-apple-system",
          "BlinkMacSystemFont",
          '"Segoe UI"',
          "sans-serif",
        ],
        mono: [
          '"JetBrains Mono"',
          "ui-monospace",
          "SFMono-Regular",
          "Menlo",
          "monospace",
        ],
      },
      borderRadius: {
        sm: "var(--radius-sm)",
        DEFAULT: "var(--radius-sm)",
        md: "var(--radius-md)",
        lg: "var(--radius-lg)",
        xl: "var(--radius-xl)",
      },
      boxShadow: {
        sm: "var(--shadow-sm)",
        DEFAULT: "var(--shadow-sm)",
        md: "var(--shadow-md)",
        lg: "var(--shadow-lg)",
      },
      transitionDuration: {
        DEFAULT: "120ms",
        fast: "120ms",
        normal: "180ms",
        slow: "260ms",
      },
      transitionTimingFunction: {
        DEFAULT: "cubic-bezier(0.2, 0.8, 0.2, 1)",
        // Something arriving: a soft start and a long glide. Leaving: a quicker exit.
        emphasized: "cubic-bezier(0.2, 0, 0, 1)",
        exit: "cubic-bezier(0.3, 0, 0.8, 0.15)",
      },
      backgroundImage: { "brand-bars": "var(--brand-bars)" },
      // content: every page's frame, 2240px - chosen by the product owner on a 2560px
      // screen: wide enough to use a big display, short of edge-to-edge rows.
      maxWidth: { content: "140rem" },
      // A 1920px window is still ~1905px wide with a scrollbar, so it qualifies.
      screens: { "3xl": "1800px" },
      keyframes: {
        "dialog-in": {
          from: { opacity: "0", transform: "translateY(4px) scale(0.98)" },
          to: { opacity: "1", transform: "none" },
        },
        "toast-in": {
          from: { opacity: "0", transform: "translateY(8px)" },
          to: { opacity: "1", transform: "none" },
        },
        // Opacity only: an element placed by its own transform (a tooltip) must not have it
        // overridden while it animates, or it jumps once the animation ends.
        "fade-in": {
          from: { opacity: "0" },
          to: { opacity: "1" },
        },
        "drawer-in": {
          from: { transform: "translateX(-100%)" },
          to: { transform: "none" },
        },
        "drawer-in-right": {
          from: { transform: "translateX(100%)" },
          to: { transform: "none" },
        },
        // A figure that just changed: a faint primary wash that fades out.
        "value-flash": {
          from: { backgroundColor: "rgb(var(--primary) / 0.05)" },
          to: { backgroundColor: "transparent" },
        },
      },
      animation: {
        "dialog-in": "dialog-in 180ms cubic-bezier(0.2, 0.8, 0.2, 1)",
        "toast-in": "toast-in 180ms cubic-bezier(0.2, 0.8, 0.2, 1)",
        "fade-in": "fade-in 120ms ease-out",
        "drawer-in": "drawer-in 180ms cubic-bezier(0.2, 0.8, 0.2, 1)",
        "drawer-in-right": "drawer-in-right 260ms cubic-bezier(0.2, 0, 0, 1)",
        "value-flash": "value-flash 600ms cubic-bezier(0.2, 0.8, 0.2, 1)",
      },
      spacing: { sidebar: "240px", rail: "64px" },
    },
  },
  plugins: [],
} satisfies Config;
