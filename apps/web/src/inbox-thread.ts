import { Schema } from "effect";
import {
  Conversation,
  conversationApi,
  supportsMailFilters,
  type MailboxView,
  type MailFilters,
} from "./inbox-contract.ts";
import { mailboxUrl } from "./mail-settings-contract.ts";

export const loadMailConversation = async (
  id: string,
  mailboxId: string | null,
  signal: AbortSignal,
  listing?: { folder: MailboxView; filters: typeof MailFilters.Type },
) => {
  const path = conversationApi(id);
  const params = new URLSearchParams();
  if (listing && supportsMailFilters(listing.folder)) {
    const { folder, filters } = listing;
    params.set("view", folder);
    if (filters.people.length || filters.companies.length)
      params.set("filters", JSON.stringify({ ...filters, status: "all" }));
  }
  const response = await fetch(
    mailboxUrl(params.size ? `${path}?${params}` : path, mailboxId),
    { cache: "no-store", signal },
  );
  return response.ok
    ? { thread: Schema.decodeUnknownSync(Conversation)(await response.json()) }
    : { status: response.status };
};
