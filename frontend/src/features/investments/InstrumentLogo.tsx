import { useEffect, useState } from "react";
import { Coins, Layers, type LucideIcon } from "lucide-react";
import { cachedLogoShape, loadLogoShape, type LogoShape } from "./logoShape";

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
 * The badge's tint, per chart slot, and Other's: a 20% tint with the body text on it is at
 * least 11:1 in both themes; a solid chart fill under white or navy text is not (UX review
 * §2). Literal strings, so Tailwind finds every class.
 */
export const TONES: Record<number | "other", { fill: string }> = {
  1: { fill: "bg-chart-1/20" },
  2: { fill: "bg-chart-2/20" },
  3: { fill: "bg-chart-3/20" },
  4: { fill: "bg-chart-4/20" },
  5: { fill: "bg-chart-5/20" },
  6: { fill: "bg-chart-6/20" },
  other: { fill: "bg-chart-other/20" },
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

/** A mark's plate padding by size, so it never touches the circle's edge. */
const PADDING: Record<Size, string> = {
  xs: "p-[3px]",
  sm: "p-1",
  md: "p-[5px]",
  lg: "p-1.5",
};

/**
 * A white edge's hairline in the light theme, an outer ring on the circle (never drawn over
 * the image): a white disc would vanish into a white card. None in the dark theme, where a
 * white disc on navy already has a crisp edge.
 */
const WHITE_EDGE = "ring-1 ring-border-strong dark:ring-0";

/** The logo's shape (`logoShape`), once worked out for this URL. */
function useLogoShape(url: string | null): LogoShape | undefined {
  const [found, setFound] = useState<{ url: string; shape: LogoShape }>();
  useEffect(() => {
    if (!url || cachedLogoShape(url)) return;
    let live = true;
    void loadLogoShape(url).then((shape) => {
      if (live) setFound({ url, shape });
    });
    return () => {
      live = false;
    };
  }, [url]);
  if (!url) return undefined;
  return cachedLogoShape(url) ?? (found?.url === url ? found.shape : undefined);
}

/**
 * A listing's logo in a circle, as finpanel keeps it (fetched and served by finpanel: the
 * browser never asks anyone else). Until it loads, or when there is none, a letter badge in
 * the ticker's tint stands in its place, so nothing shifts. Once loaded the tint goes (it
 * would bleed through the logo's anti-aliased edge), and nothing is drawn over the image:
 * a logo that fills its file fills the circle; a mark sits padded on a plate, white (near
 * white in dark), or navy for a white mark (charts UX spec §1). Shown beside the listing's
 * name, so it is silent for screen readers; `label` is for a logo shown without its name.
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
  const shape = useLogoShape(url && !failed.has(url) ? url : null);
  const showImage = !!url && !!shape && !failed.has(url);
  const loaded = showImage && state.url === url && state.loaded;
  const tone = TONES[logoTone(instrument.symbol)]!;
  const white = shape && (shape.kind === "mark" ? !shape.light : shape.light);
  const edge = loaded ? (white ? WHITE_EDGE : "") : tone.fill;

  return (
    <span
      {...(label ? { role: "img", "aria-label": label } : {})}
      className={`relative inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full text-text ${box} ${edge}`}
    >
      <span aria-hidden="true" className={`leading-none ${letter}`}>
        {logoLetter(instrument)}
      </span>
      {showImage && url && shape && (
        <img
          src={shape.src}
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
          data-shape={shape.kind}
          className={`absolute inset-0 size-full transition-opacity duration-fast motion-reduce:transition-none ${
            shape.kind === "full"
              ? "object-cover"
              : `object-contain ${PADDING[size]} ${
                  shape.light ? "bg-brand-navy" : "bg-surface dark:bg-text"
                }`
          } ${loaded ? "opacity-100" : "opacity-0"}`}
        />
      )}
    </span>
  );
}

/**
 * A round icon badge, the logos' circle: a kind's or a sector's mark in the legends, the
 * donut's centre and the holdings' group headings. `tint` is its slice's 20% tint with the
 * icon in the body text; without one, neutral (a slice of several things, or Unknown). The
 * icon never takes the chart colour: amber and teal on their own tint fall under 3:1 in the
 * light theme. Decorative: the name beside it says what it is.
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
      className={`inline-flex shrink-0 items-center justify-center rounded-full ${SIZES[size].box} ${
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
  return (
    <IconBadge
      icon={group === "altcoins" ? Coins : Layers}
      size={size}
      data-group={group}
    />
  );
}
