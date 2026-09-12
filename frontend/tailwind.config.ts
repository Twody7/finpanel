import type { Config } from "tailwindcss";

export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  darkMode: ["class", '[data-theme="dark"]'],
  theme: {
    extend: {
      colors: {
        surface: "rgb(var(--surface) / <alpha-value>)",
        "surface-muted": "rgb(var(--surface-muted) / <alpha-value>)",
        text: "rgb(var(--text) / <alpha-value>)",
        "text-muted": "rgb(var(--text-muted) / <alpha-value>)",
        accent: "rgb(var(--accent) / <alpha-value>)",
        positive: "rgb(var(--positive) / <alpha-value>)",
        negative: "rgb(var(--negative) / <alpha-value>)",
        warning: "rgb(var(--warning) / <alpha-value>)",
        // Foreground colours for text on a filled accent/positive/negative surface.
        "on-accent": "rgb(var(--on-accent) / <alpha-value>)",
        "on-positive": "rgb(var(--on-positive) / <alpha-value>)",
        "on-negative": "rgb(var(--on-negative) / <alpha-value>)",
      },
      borderRadius: { DEFAULT: "0.5rem", lg: "0.75rem" },
    },
  },
  plugins: [],
} satisfies Config;
