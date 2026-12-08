import ipaddr from "ipaddr.js";
import { calendarFeedUrlLimit } from "../calendar-contract.ts";
import { iconHostname } from "../website-icon-host.ts";
import { isPublicAddress } from "./public-address.ts";

export const addressHost = (host: string) => host.replace(/^\[|\]$/gu, "");

export const httpsFeedUrl = (url: URL | null) => {
  if (
    !url ||
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.port ||
    url.href.length > calendarFeedUrlLimit
  )
    return null;
  const host = addressHost(url.hostname);
  if (ipaddr.isValid(host) ? !isPublicAddress(host) : !iconHostname(host))
    return null;
  url.hash = "";
  return url;
};

export const calendarFeedUrl = (value: string) =>
  httpsFeedUrl(URL.parse(value.trim().replace(/^webcal:\/\//iu, "https://")));
