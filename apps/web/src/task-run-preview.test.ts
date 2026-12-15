import { expect, it } from "@effect/vitest";
import { previewSummary, previewDetails } from "./task-run-preview.ts";

it("keeps the same run's link readable in plain text and extracts a deep link for Latest run", () => {
  const id = crypto.randomUUID();
  const root = "https://one--r" + id.replaceAll("-", "") + ".oru.run/";
  const link = root + "app/tasks?status=done#latest";
  const summary = previewSummary("Verified.\n" + link, root);
  expect(previewDetails({ id, summary })).toEqual({
    summary: "Verified.",
    previewUrl: link,
  });
  expect(
    previewDetails({ id: crypto.randomUUID(), summary }).previewUrl,
  ).toBeUndefined();
  expect(
    previewDetails({ id, summary: root.replace("https://", "https://me@") })
      .previewUrl,
  ).toBeUndefined();
  expect(previewSummary("Normal")).toBe("Normal");
  expect(previewSummary(undefined, root)).toBe(root);
  const long = previewSummary("a".repeat(2000), root);
  expect(long.length).toBe(2000);
  expect(previewDetails({ id, summary: long }).previewUrl).toBe(root);
});
