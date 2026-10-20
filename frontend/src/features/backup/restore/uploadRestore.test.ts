import { setCsrfToken } from "@/shared/api/client";
import { ApiError } from "@/shared/api/errors";
import { FakeXhr, installFakeXhr, problemBody } from "@/test/fakeXhr";
import { server, http, HttpResponse } from "@/test/server";
import { readyBoot, RestoreLost, uploadRestore } from "./uploadRestore";

const RESULT = { state: "restarting", key_source: "generated", boot_id: "b1" };

beforeEach(() => installFakeXhr());
afterEach(() => {
  vi.unstubAllGlobals();
  setCsrfToken(null);
});

const form = () => {
  const f = new FormData();
  f.append("key", "k");
  return f;
};

function start(
  opts: Partial<Parameters<typeof uploadRestore>[2]> = {},
  path: "/backup/restore" | "/setup/restore" = "/backup/restore",
) {
  const progress = vi.fn();
  const uploaded = vi.fn();
  const done = uploadRestore(path, form(), {
    ...opts,
    on: { progress, uploaded },
  });
  // A rejection is read by each test; this keeps an unread one from failing the run.
  done.catch(() => {});
  return { done, progress, uploaded, xhr: FakeXhr.last! };
}

test("posts with the session cookie and the CSRF token, and reports bytes sent", async () => {
  setCsrfToken("csrf-1");
  const { done, progress, uploaded, xhr } = start();
  expect(xhr.method).toBe("POST");
  expect(xhr.url).toBe(new URL("/api/v1/backup/restore", location.origin).href);
  expect(xhr.withCredentials).toBe(true);
  expect(xhr.headers["X-CSRF-Token"]).toBe("csrf-1");
  expect(xhr.headers["X-Setup-Token"]).toBeUndefined();
  xhr.progress(10, 40);
  expect(progress).toHaveBeenCalledWith(10, 40);
  xhr.finishUpload();
  expect(uploaded).toHaveBeenCalledOnce();
  xhr.respond(202, RESULT);
  await expect(done).resolves.toEqual(RESULT);
});

test("the setup route carries the trimmed setup token in its header", () => {
  const { xhr } = start({ setupToken: "  tok-1 \n" }, "/setup/restore");
  expect(xhr.url).toBe(new URL("/api/v1/setup/restore", location.origin).href);
  expect(xhr.headers["X-Setup-Token"]).toBe("tok-1");
});

test("a refusal is an ApiError with its reason, and a 429 keeps Retry-After", async () => {
  const refused = start();
  refused.xhr.respond(400, problemBody(400, "wrong_key", "nope"));
  const err = await refused.done.catch((e: unknown) => e);
  expect(err).toBeInstanceOf(ApiError);
  expect((err as ApiError).extensions.reason).toBe("wrong_key");

  const limited = start();
  limited.xhr.respond(429, problemBody(429, null), { "Retry-After": "1800" });
  const tooMany = (await limited.done.catch((e: unknown) => e)) as ApiError;
  expect(tooMany.status).toBe(429);
  expect(tooMany.retryAfter).toBe(1800);
});

test("a dropped connection before the upload ended is a network error: nothing was restored", async () => {
  const { done, xhr } = start();
  xhr.progress(5, 40);
  xhr.fail();
  const err = (await done.catch((e: unknown) => e)) as ApiError;
  expect(err).toBeInstanceOf(ApiError);
  expect(err.status).toBe(0);
  expect(err.type).toBe("network");
});

test("a dropped connection, or a proxy's bare 502/504, after the upload ended is a lost answer", async () => {
  const dropped = start();
  dropped.xhr.finishUpload();
  dropped.xhr.fail();
  await expect(dropped.done).rejects.toBeInstanceOf(RestoreLost);

  for (const status of [502, 504]) {
    const proxy = start();
    proxy.xhr.finishUpload();
    proxy.xhr.respond(status, "<html>Bad Gateway</html>");
    await expect(proxy.done).rejects.toBeInstanceOf(RestoreLost);
  }

  // The api's own JSON problem is an answer, even after the upload.
  const answered = start();
  answered.xhr.finishUpload();
  answered.xhr.respond(500, problemBody(500, "failed", "x"));
  await expect(answered.done).rejects.toBeInstanceOf(ApiError);
});

test("aborting stops the request and rejects with an AbortError", async () => {
  const controller = new AbortController();
  const { done, xhr } = start({ signal: controller.signal });
  controller.abort();
  expect(xhr.aborted).toBe(true);
  const err = (await done.catch((e: unknown) => e)) as DOMException;
  expect(err.name).toBe("AbortError");
});

test("readyBoot names the api process now answering, and fails when none answers", async () => {
  server.use(
    http.get("/api/v1/ready", () =>
      HttpResponse.json({
        status: "ok",
        database: "ok",
        version: "x",
        boot_id: "b7",
      }),
    ),
  );
  await expect(readyBoot()).resolves.toBe("b7");
  server.use(
    http.get("/api/v1/ready", () => new HttpResponse(null, { status: 502 })),
  );
  await expect(readyBoot()).rejects.toBeInstanceOf(ApiError);
});

test("an abort once the last byte is out is a lost answer, never 'nothing was restored'", async () => {
  const controller = new AbortController();
  const { done, xhr } = start({ signal: controller.signal });
  xhr.finishUpload();
  xhr.abort();
  await expect(done).rejects.toBeInstanceOf(RestoreLost);
});

test("readyBoot stops when its signal aborts", async () => {
  server.use(http.get("/api/v1/ready", () => new Promise<Response>(() => {})));
  const controller = new AbortController();
  const asked = readyBoot(controller.signal);
  controller.abort();
  await expect(asked).rejects.toMatchObject({ name: "AbortError" });
});
