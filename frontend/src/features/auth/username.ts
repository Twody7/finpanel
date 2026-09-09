/** Mirrors the backend rule: 3–64 chars of lowercase letters, digits, dot, underscore, hyphen. */
export const USERNAME_MIN = 3;
export const USERNAME_MAX = 64;
const USERNAME_RE = /^[a-z0-9._-]+$/;

/** Normalise as the user types so what they see is what the server stores. */
export const normaliseUsername = (raw: string) => raw.toLowerCase();

export type UsernameProblem = "tooShort" | "tooLong" | "chars" | null;

export function usernameProblem(value: string): UsernameProblem {
  const v = value.trim();
  if (v.length < USERNAME_MIN) return "tooShort";
  if (v.length > USERNAME_MAX) return "tooLong";
  if (!USERNAME_RE.test(v)) return "chars";
  return null;
}
