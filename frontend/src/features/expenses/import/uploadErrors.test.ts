import i18n from "@/shared/i18n";
import { ApiError } from "@/shared/api/errors";
import {
  MAX_IMPORT_BYTES,
  UploadInterrupted,
  asksToChooseAgain,
  formatMegabytes,
  importErrorMessage,
  tooLargeMessage,
} from "./uploadErrors";

const t = i18n.t.bind(i18n);
const MB = 1024 * 1024;

test("the limit mirrors the importer's 5 MiB", () => {
  expect(MAX_IMPORT_BYTES).toBe(5 * MB);
});

test("sizes read in the household's number format", () => {
  expect(formatMegabytes(6.2 * MB, "en-GB")).toBe("6.2 MB");
  expect(formatMegabytes(6.2 * MB, "pt-PT")).toBe("6,2 MB");
  expect(formatMegabytes(5 * MB, "en-GB")).toBe("5 MB");
});

test("a size just over the limit rounds up, so it never reads as the limit", () => {
  expect(formatMegabytes(MAX_IMPORT_BYTES + 1, "en-GB")).toBe("5.1 MB");
  expect(formatMegabytes(MAX_IMPORT_BYTES + 1, "pt-PT")).toBe("5,1 MB");
});

test("too large names the size, the limit and what to do", () => {
  expect(tooLargeMessage(t, "en-GB", 6 * MB)).toBe(
    "The file is 6 MB, and the import takes files up to 5 MB. To make it smaller, delete pictures, charts or sheets you don't need, or save just the sheet you want to import as .csv. Then choose the smaller file.",
  );
});

test("a server's 413, an interrupted upload and anything else map to their messages", () => {
  expect(
    importErrorMessage(new ApiError(413, "error", "", ""), t, "en-GB"),
  ).toBe(
    "The file was turned away as too large before it reached finpanel's import, although the import takes files up to 5 MB: an upload limit on the way is set lower. Whoever set up finpanel can raise it. Until then, save just the sheet you want to import as .csv and choose that file.",
  );
  expect(importErrorMessage(new UploadInterrupted(), t, "en-GB")).toBe(
    "The file didn't finish uploading. If it's in Google Drive, iCloud Drive, OneDrive or Dropbox, make it available offline or copy it to this device. Close it in any app that has it open. Then choose it again.",
  );
  expect(
    importErrorMessage(
      new ApiError(422, "unprocessable", "Unprocessable", "Bad file"),
      t,
      "en-GB",
    ),
  ).toBe("Bad file");
  expect(
    importErrorMessage(new ApiError(400, "error", "", ""), t, "en-GB"),
  ).toMatch(/^Something went wrong \(HTTP 400\)\./);
});

test("a 408 is an upload that didn't finish: nginx gave up waiting for the rest of the body", () => {
  const timeout = new ApiError(408, "error", "", "");
  expect(asksToChooseAgain(timeout)).toBe(true);
  expect(importErrorMessage(timeout, t, "en-GB")).toBe(
    importErrorMessage(new UploadInterrupted(), t, "en-GB"),
  );
  expect(importErrorMessage(timeout, t, "en-GB")).toMatch(
    /^The file didn't finish uploading\./,
  );
});
