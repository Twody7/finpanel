export type FieldError = { field: string; message: string };

export class ApiError extends Error {
  status: number;
  type: string;
  title: string;
  detail: string;
  /** RFC 9457 extension: per-field validation messages (empty for non-validation errors). */
  errors: FieldError[];
  /** RFC 9457 extension members other than `errors` (e.g. `locked_until`), as sent. */
  extensions: Record<string, unknown>;
  /** The response's Retry-After, in seconds from now; null when it sent none. */
  retryAfter: number | null;

  constructor(
    status: number,
    type: string,
    title: string,
    detail: string,
    errors: FieldError[] = [],
    extensions: Record<string, unknown> = {},
    retryAfter: number | null = null,
  ) {
    super(detail || title);
    this.status = status;
    this.type = type;
    this.title = title;
    this.detail = detail;
    this.errors = errors;
    this.extensions = extensions;
    this.retryAfter = retryAfter;
  }
}

export const isApiError = (e: unknown): e is ApiError => e instanceof ApiError;

/**
 * Split an error into per-field messages (keyed by field name) and the remainder that has
 * no field to attach to. Non-API errors have no field messages.
 */
export function splitFieldErrors(
  e: unknown,
  knownFields: readonly string[],
): { fields: Record<string, string>; rest: FieldError[] } {
  if (!isApiError(e)) return { fields: {}, rest: [] };
  const fields: Record<string, string> = {};
  const rest: FieldError[] = [];
  for (const fe of e.errors) {
    if (knownFields.includes(fe.field) && !(fe.field in fields))
      fields[fe.field] = fe.message;
    else rest.push(fe);
  }
  return { fields, rest };
}
