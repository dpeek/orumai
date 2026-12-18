import { searchOrder, type SearchFilters } from "../search-contract.ts";

// The column and parameter expressions are supplied by the query, while
// the words are bound as JSON. LIKE wildcards have no special meaning here.
export const titleWordsSql = (title: string, words: string) => `NOT EXISTS (
  SELECT 1 FROM json_each(${words}) word
  WHERE instr(lower(${title}), lower(word.value)) = 0
)`;

export const searchOrderSql = (sort: SearchFilters["sort"]) =>
  searchOrder(sort)
    .map((field) =>
      field === "title" || field === "workspaceName"
        ? `${field} COLLATE NOCASE`
        : field,
    )
    .join(", ");
