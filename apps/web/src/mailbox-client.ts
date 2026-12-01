import { mailboxParameter, mailboxUrl } from "./mail-settings-contract.ts";

export const mailboxFromSearch = (search: string) =>
  new URLSearchParams(search).get(mailboxParameter);

export const selectedMailbox = () =>
  typeof window === "undefined"
    ? null
    : mailboxFromSearch(window.location.search);

export const selectedMailboxUrl = (path: string) =>
  mailboxUrl(path, selectedMailbox());

export const mailFetch = (path: string, init?: RequestInit) =>
  fetch(selectedMailboxUrl(path), init);
