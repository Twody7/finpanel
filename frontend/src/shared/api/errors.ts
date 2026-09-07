export class ApiError extends Error {
  status: number;
  type: string;
  title: string;
  detail: string;

  constructor(status: number, type: string, title: string, detail: string) {
    super(detail || title);
    this.status = status;
    this.type = type;
    this.title = title;
    this.detail = detail;
  }
}

export const isApiError = (e: unknown): e is ApiError => e instanceof ApiError;
