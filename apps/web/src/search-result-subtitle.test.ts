import { expect, it } from "@effect/vitest";
import { searchResultSubtitle } from "./search-result-subtitle.ts";
import type { SearchResult } from "./search-contract.ts";

const timestamp = new Date(2025, 3, 9, 12).getTime();
const date = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(
  timestamp,
);
const base = {
  id: "00000000-0000-4000-8000-000000000001",
  title: "Launch",
  timestamp,
};

it.each<{ row: SearchResult; subtitle: string }>([
  {
    row: {
      ...base,
      kind: "mail",
      mailboxId: "personal",
      correspondent: "Sam Rivera",
    },
    subtitle: `Sam Rivera · ${date}`,
  },
  {
    row: {
      ...base,
      kind: "task",
      metadata: { kind: "task", projectName: "Launch", status: "in-progress" },
    },
    subtitle: "Launch · In progress",
  },
  {
    row: {
      ...base,
      kind: "project",
      metadata: { kind: "project", description: " Coordinate the launch. " },
    },
    subtitle: "Coordinate the launch.",
  },
  {
    row: {
      ...base,
      kind: "file",
      metadata: {
        kind: "file",
        authored: true,
        mediaType: "text/markdown",
        size: 78,
      },
    },
    subtitle: `Markdown document · ${date}`,
  },
  {
    row: {
      ...base,
      kind: "file",
      metadata: {
        kind: "file",
        authored: false,
        mediaType: "application/pdf",
        size: 1024,
      },
    },
    subtitle: "PDF · 1 KB",
  },
  {
    row: { ...base, kind: "link", title: "https://example.com:8080/launch" },
    subtitle: "example.com",
  },
  {
    row: {
      ...base,
      kind: "contact",
      metadata: {
        kind: "contact",
        contactKind: "person",
        address: "sam@example.com",
      },
    },
    subtitle: "sam@example.com",
  },
  {
    row: {
      ...base,
      kind: "contact",
      metadata: {
        kind: "contact",
        contactKind: "company",
        address: "example.com",
      },
    },
    subtitle: "example.com",
  },
])(
  "describes $row.kind results with available metadata",
  ({ row, subtitle }) => {
    expect(searchResultSubtitle(row)).toBe(subtitle);
  },
);

it("uses available dates, types and workspace labels for incomplete results", () => {
  expect(
    searchResultSubtitle({ ...base, kind: "mail", mailboxId: "personal" }),
  ).toBe(date);
  expect(searchResultSubtitle({ ...base, kind: "project" }, "Operations")).toBe(
    `Operations · Project · ${date}`,
  );
  expect(searchResultSubtitle({ ...base, kind: "link", timestamp: 0 })).toBe(
    "Link",
  );
  expect(
    searchResultSubtitle({
      ...base,
      kind: "contact",
      timestamp: 0,
      metadata: { kind: "contact", contactKind: "company", address: null },
    }),
  ).toBe("Company");
  expect(
    searchResultSubtitle(
      {
        ...base,
        kind: "task",
        metadata: { kind: "task", projectName: null, status: "not-started" },
      },
      "Operations",
    ),
  ).toBe("Operations · Not started");
});
