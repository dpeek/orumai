import type { TaskRun } from "./task-run-contract.ts";

// Older clients render the URL as text. Newer clients move the last line
// into a link only if it names this exact run.
export function previewDetails({
  id,
  summary,
}: Pick<TaskRun, "id" | "summary">) {
  const last = summary?.split("\n").at(-1);
  if (last?.startsWith("https://")) {
    const url = URL.parse(last);
    const label = url?.hostname.split(".")[0];
    if (
      url &&
      !url.username &&
      !url.password &&
      !url.port &&
      url.href === last &&
      /^[a-z0-9][a-z0-9-]*--r[0-9a-f]{32}$/u.test(label ?? "") &&
      label?.endsWith("--r" + id.replaceAll("-", "")) &&
      url.hostname.includes(".")
    ) {
      return {
        summary: summary!.slice(0, -last.length).trimEnd(),
        previewUrl: last,
      };
    }
  }
  return { summary, previewUrl: undefined };
}

export function previewSummary<T extends string | undefined>(
  summary: T,
  root?: string,
): T | string {
  if (!root) return summary;
  const body = summary?.trimEnd() ?? "";
  const last = body.split("\n").at(-1);
  if (last?.startsWith(root) && URL.parse(last)?.href === last) return body;
  const limit = 2000 - root.length - 2;
  const text =
    body.length > limit ? body.slice(0, limit - 1).toWellFormed() + "…" : body;
  return text ? text + "\n\n" + root : root;
}
