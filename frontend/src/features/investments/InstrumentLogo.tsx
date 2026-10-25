import { useState } from "react";
import { Coins, Layers } from "lucide-react";

type Size = "xs" | "sm" | "md" | "lg";

/** The circle, and the fallback letter's type, by size: 20px, 24px, 32px or 40px (the
 *  donut's centre). */
const SIZES: Record<Size, { box: string; px: number; letter: string }> = {
  xs: { box: "size-5", px: 20, letter: "text-[10px] font-semibold" },
  sm: { box: "size-6", px: 24, letter: "text-[11px] font-semibold" },
  md: { box: "size-8", px: 32, letter: "text-sm font-semibold" },
  lg: { box: "size-10", px: 40, letter: "text-base font-semibold" },
};

/**
 * The badge's tint and ring, per chart slot. A 20% tint with the body text on it is at least
 * 11:1 in both themes; a solid chart fill under white or navy text is not (UX review §2).
 * Literal strings, so Tailwind finds every class.
 */
export const TONES: Record<number, { fill: string; ring: string }> = {
  1: { fill: "bg-chart-1/20", ring: "ring-chart-1/50" },
  2: { fill: "bg-chart-2/20", ring: "ring-chart-2/50" },
  3: { fill: "bg-chart-3/20", ring: "ring-chart-3/50" },
  4: { fill: "bg-chart-4/20", ring: "ring-chart-4/50" },
  5: { fill: "bg-chart-5/20", ring: "ring-chart-5/50" },
  6: { fill: "bg-chart-6/20", ring: "ring-chart-6/50" },
};

/**
 * Which chart slot (1–6) a ticker's badge takes: FNV-1a (32 bits) of the upper-cased symbol,
 * so the same ticker has the same colour on every page and device.
 */
export function logoTone(symbol: string): number {
  let hash = 0x811c9dc5;
  for (const ch of symbol.toUpperCase()) {
    hash ^= ch.codePointAt(0)!;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return (hash % 6) + 1;
}

/** The badge's letter: the ticker's first A–Z or 0–9, else the name's first letter. */
export function logoLetter(i: { symbol: string; name: string }): string {
  const fromSymbol = /[A-Z0-9]/.exec(i.symbol.toUpperCase())?.[0];
  if (fromSymbol) return fromSymbol;
  return (/\p{L}|\p{N}/u.exec(i.name)?.[0] ?? "?").toUpperCase();
}

/** Logos that failed to load this session: never asked for again, so nothing flickers. */
const failed = new Set<string>();

export const logoUrl = (instrumentId: string) =>
  `/api/v1/investments/instruments/${instrumentId}/logo`;

/**
 * A listing's logo in a circle, as finpanel keeps it (fetched and served by finpanel: the
 * browser never asks anyone else). Until it loads, or when there is none, a letter badge in
 * the ticker's tint stands in its place, so nothing shifts. Shown beside the listing's name,
 * so it is silent for screen readers; `label` is for a logo shown without its name.
 */
export function InstrumentLogo({
  instrument,
  size,
  label,
}: {
  /** A listing not held yet has no id and no logo: the badge alone. */
  instrument: { id?: string; symbol: string; name: string; has_logo?: boolean };
  size: Size;
  label?: string;
}) {
  const { box, px, letter } = SIZES[size];
  const url =
    instrument.has_logo && instrument.id ? logoUrl(instrument.id) : null;
  // Load and failure belong to one URL: a badge handed another listing starts over.
  const [state, setState] = useState<{ url: string | null; loaded: boolean }>({
    url,
    loaded: false,
  });
  const [, setBroken] = useState(0);
  const loaded = state.url === url && state.loaded;
  const showImage = !!url && !failed.has(url);
  const tone = TONES[logoTone(instrument.symbol)]!;

  return (
    <span
      {...(label ? { role: "img", "aria-label": label } : {})}
      className={`relative inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full text-text ${box} ${tone.fill}`}
    >
      <span aria-hidden="true" className={`leading-none ${letter}`}>
        {logoLetter(instrument)}
      </span>
      {showImage && (
        <img
          src={url}
          alt=""
          width={px}
          height={px}
          loading="lazy"
          decoding="async"
          draggable={false}
          onLoad={() => setState({ url, loaded: true })}
          onError={() => {
            failed.add(url);
            setBroken((n) => n + 1);
          }}
          // A light plate behind the logo: the files keep their transparency, and a dark
          // mark on a transparent ground would vanish in the dark theme (or show the letter
          // through). White in light, the near-white text colour in dark: tokens only.
          className={`absolute inset-0 size-full bg-surface object-cover transition-opacity duration-fast motion-reduce:transition-none dark:bg-text ${
            loaded ? "opacity-100" : "opacity-0"
          }`}
        />
      )}
      {/* The edge, drawn over the image (an inset ring on the circle itself would sit under
          it): the badge's tint, or the border colour once a logo shows. */}
      <span
        aria-hidden="true"
        className={`pointer-events-none absolute inset-0 rounded-full ring-1 ring-inset ${
          showImage && loaded ? "ring-border" : tone.ring
        }`}
      />
    </span>
  );
}

/**
 * The mark of a slice that stands for several holdings: Altcoins (coins) or Other (layers).
 * The badge's circle, but neutral: it names no ticker, so it takes no ticker's tint (UX review
 * feedback-2 §4). Decorative: the name beside it, or the legend, says what it is.
 */
export function GroupLogo({
  group,
  size,
}: {
  group: "altcoins" | "other";
  size: "xs" | "lg";
}) {
  const Icon = group === "altcoins" ? Coins : Layers;
  return (
    <span
      aria-hidden="true"
      data-group={group}
      className={`inline-flex shrink-0 items-center justify-center rounded-full bg-surface-subtle text-text-muted ring-1 ring-inset ring-border ${SIZES[size].box}`}
    >
      <Icon className={size === "xs" ? "h-3 w-3" : "h-5 w-5"} />
    </span>
  );
}
