import { expect, vi } from "vitest";

/**
 * A stand-in for XMLHttpRequest that a test drives step by step: upload progress, the end of
 * the upload, then an answer or a dropped connection. MSW's XHR interception fires the upload
 * events only together with the answer, and turns a jsdom File into an unnamed blob, so the
 * restore upload's tests use this instead.
 */
export class FakeXhr {
  static all: FakeXhr[] = [];
  static get last(): FakeXhr | undefined {
    return FakeXhr.all[FakeXhr.all.length - 1];
  }

  method = "";
  url = "";
  withCredentials = false;
  headers: Record<string, string> = {};
  body: unknown = null;
  status = 0;
  responseText = "";
  aborted = false;
  upload: {
    onprogress: ((e: ProgressEvent) => void) | null;
    onload: (() => void) | null;
  } = { onprogress: null, onload: null };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  private answerHeaders: Record<string, string> = {};

  constructor() {
    FakeXhr.all.push(this);
  }

  open(method: string, url: string) {
    this.method = method;
    this.url = url;
  }

  setRequestHeader(name: string, value: string) {
    this.headers[name] = value;
  }

  getResponseHeader(name: string): string | null {
    return this.answerHeaders[name.toLowerCase()] ?? null;
  }

  send(body: unknown) {
    this.body = body;
  }

  abort() {
    this.aborted = true;
    this.onabort?.();
  }

  // --- what the test drives ---

  progress(loaded: number, total: number) {
    this.upload.onprogress?.({
      lengthComputable: true,
      loaded,
      total,
    } as ProgressEvent);
  }

  finishUpload() {
    this.upload.onload?.();
  }

  respond(status: number, body: unknown, headers: Record<string, string> = {}) {
    this.status = status;
    this.responseText = typeof body === "string" ? body : JSON.stringify(body);
    this.answerHeaders = Object.fromEntries(
      Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]),
    );
    this.onload?.();
  }

  /** The connection dropped: no answer at all. */
  fail() {
    this.status = 0;
    this.onerror?.();
  }

  /** The multipart fields sent: a value, or a file's name. */
  fields(): Record<string, string> {
    if (!(this.body instanceof FormData)) return {};
    return Object.fromEntries(
      [...this.body.entries()].map(([k, v]) => [
        k,
        typeof v === "string" ? v : v.name,
      ]),
    );
  }
}

/**
 * The upload request, once the form has sent it. The form first asks GET /ready (an MSW
 * answer) and re-renders, which takes well over vi.waitFor's default second on a loaded
 * machine: wait longer here, and give the test itself room (`XHR_TEST_TIMEOUT`).
 */
export async function sentXhr(): Promise<FakeXhr> {
  await vi.waitFor(() => expect(FakeXhr.last).toBeDefined(), {
    timeout: 5000,
  });
  return FakeXhr.last!;
}

/** For files whose tests wait on `sentXhr`: vitest's default 5 s leaves no margin. */
export const XHR_TEST_TIMEOUT = 15_000;

/** Replace XMLHttpRequest for one test: call vi.unstubAllGlobals() in afterEach to put it back. */
export function installFakeXhr() {
  FakeXhr.all = [];
  vi.stubGlobal("XMLHttpRequest", FakeXhr);
}

/** A problem answer, as the api sends one. */
export const problemBody = (
  status: number,
  reason: string | null,
  detail = "",
) => ({
  type: "https://finpanel.dev/problems/x",
  title: "x",
  status,
  detail,
  ...(reason ? { reason } : {}),
});
