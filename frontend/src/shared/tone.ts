import { sign } from "./decimal";

/**
 * The colour of a net figure: green above zero, red below, plain at zero. Always paired with
 * the figure's own sign, so the colour is never the only cue.
 */
export function netTone(value: string): string {
  const s = sign(value);
  return s > 0 ? "text-success" : s < 0 ? "text-danger" : "";
}
