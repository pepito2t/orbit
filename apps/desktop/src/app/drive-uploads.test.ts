import { afterEach, describe, expect, it } from "vitest";
import type { DriveUploadEvent } from "../bindings";
import { clearFinishedUploads, handleUploadEvent, percent, uploads } from "./drive-uploads";

afterEach(() => {
  for (const upload of uploads()) handleUploadEvent({ ...upload, state: "done" });
  clearFinishedUploads();
});

const event = (id: string, state: DriveUploadEvent["state"], sent = 0): DriveUploadEvent => ({
  id,
  account_id: "work",
  name: `${id}.pdf`,
  sent,
  total: 200,
  state,
  error: null,
});

describe("Drive uploads", () => {
  it("follows each file by id and keeps the finished ones until cleared", () => {
    handleUploadEvent(event("a", "queued"));
    handleUploadEvent(event("b", "queued"));
    handleUploadEvent(event("a", "running", 100));
    expect(uploads().map((upload) => upload.id)).toEqual(["a", "b"]);
    expect(percent(uploads()[0] as DriveUploadEvent)).toBe(50);

    handleUploadEvent(event("a", "done", 200));
    clearFinishedUploads();
    expect(uploads().map((upload) => upload.id)).toEqual(["b"]);
  });

  it("counts an empty file as complete", () => {
    expect(percent({ sent: 0, total: 0 })).toBe(100);
  });
});
