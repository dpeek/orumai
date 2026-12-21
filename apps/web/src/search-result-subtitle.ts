import { fileSize } from "./file-display.ts";
import { itemCatalog } from "./items-contract.ts";
import type { SearchResult } from "./search-contract.ts";
import { taskStatusLabels } from "./tasks-contract.ts";

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
const resultDate = (timestamp: number) => {
  const date = new Date(timestamp);
  return timestamp !== 0 && Number.isFinite(date.getTime())
    ? dateFormat.format(date)
    : "";
};

const mediaLabels = new Map([
  ["application/pdf", "PDF"],
  ["image/gif", "GIF"],
  ["image/jpeg", "JPEG"],
  ["image/png", "PNG"],
  ["image/webp", "WebP"],
  ["text/markdown", "Markdown"],
  ["text/plain", "Plain text"],
]);
const fileTypeLabel = (value: string) => {
  const type = value.split(";", 1)[0]?.trim().toLowerCase();
  return type && type !== "application/octet-stream"
    ? (mediaLabels.get(type) ?? type)
    : "";
};

const joinSubtitle = (...parts: readonly (string | null | undefined)[]) =>
  parts
    .map((part) => part?.trim())
    .filter(Boolean)
    .join(" · ");

const subtitleDetails = (row: SearchResult): string => {
  if (row.kind === "mail")
    return joinSubtitle(row.correspondent, resultDate(row.timestamp));
  if (row.kind === "link") return URL.parse(row.title)?.hostname ?? "";

  const metadata = row.metadata;
  if (!metadata || row.kind !== metadata.kind) return "";
  switch (metadata.kind) {
    case "task":
      return joinSubtitle(
        metadata.projectName,
        taskStatusLabels[metadata.status],
      );
    case "project":
      return metadata.description.trim();
    case "file": {
      const label = fileTypeLabel(metadata.mediaType);
      return metadata.authored
        ? joinSubtitle(
            label ? `${label} document` : "Document",
            resultDate(row.timestamp),
          )
        : joinSubtitle(label || "File", fileSize(metadata.size));
    }
    case "contact":
      return metadata.address?.trim() ?? "";
  }
};

export const searchResultSubtitle = (row: SearchResult, workspace?: string) => {
  const type =
    row.kind === "mail"
      ? "Mail"
      : row.kind === "contact" && row.metadata?.kind === "contact"
        ? row.metadata.contactKind === "company"
          ? "Company"
          : "Person"
        : itemCatalog[row.kind].label;
  return joinSubtitle(
    workspace,
    subtitleDetails(row) || joinSubtitle(type, resultDate(row.timestamp)),
  );
};
