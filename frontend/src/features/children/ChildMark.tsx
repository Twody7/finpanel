import { logoTone } from "@/features/investments/InstrumentLogo";
import { TONES } from "@/shared/charts/colours";

/** The mark's letter: the name's first letter, upper-cased in the household's own way. */
export const childLetter = (name: string) =>
  (/\p{L}|\p{N}/u.exec(name)?.[0] ?? "?").toLocaleUpperCase();

/**
 * A child's letter mark: the instrument badge applied to a name (UX review §3.3), the same
 * tint for the same name on every page. Always beside the visible name, so silent for screen
 * readers. 20px only: tabs, the Admin list.
 */
export function ChildMark({ name }: { name: string }) {
  const tone = TONES[logoTone(name)]!;
  return (
    <span
      aria-hidden="true"
      data-tone={logoTone(name)}
      className={`inline-flex size-5 shrink-0 items-center justify-center rounded-full text-text ${tone.fill}`}
    >
      <span className="text-[10px] font-semibold leading-none">
        {childLetter(name)}
      </span>
    </span>
  );
}
