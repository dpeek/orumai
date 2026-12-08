import ipaddr from "ipaddr.js";
import { calendarFeedUrlLimit } from "../calendar-contract.ts";
import { addressHost, httpsFeedUrl } from "./calendar-feed-url.ts";
import { isPublicAddress, resolvesPublicly } from "./public-address.ts";

const downloadTimeout = 8_000;
const maxFeedBytes = 1024 * 1024;
const maxRedirects = 3;
const redirects = new Set([301, 302, 303, 307, 308]);

const readFeedBody = async (response: Response, signal: AbortSignal) => {
  const body = response.body;
  const length = response.headers.get("content-length");
  if (
    !body ||
    (length !== null && Number(length) > maxFeedBytes) ||
    response.headers.has("content-range")
  ) {
    void body?.cancel().catch(() => undefined);
    throw new Error("Invalid calendar download.");
  }

  const reader = body.getReader();
  const cancel = () => void reader.cancel().catch(() => undefined);
  signal.addEventListener("abort", cancel, { once: true });
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let total = 0;
  const text: string[] = [];
  try {
    while (true) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxFeedBytes) throw new Error("Calendar download too large.");
      text.push(decoder.decode(value, { stream: true }));
    }
    signal.throwIfAborted();
    if (
      length !== null &&
      [null, "identity"].includes(response.headers.get("content-encoding")) &&
      Number(length) !== total
    )
      throw new Error("Incomplete calendar download.");
    text.push(decoder.decode());
    return text.join("");
  } finally {
    signal.removeEventListener("abort", cancel);
    cancel();
  }
};

const requestFeed = async (
  source: string,
  appOrigin: string,
  signal: AbortSignal,
) => {
  const appHost = addressHost(new URL(appOrigin).hostname).replace(/\.$/u, "");
  let target = httpsFeedUrl(URL.parse(source));
  for (let hop = 0; target && hop <= maxRedirects; hop++) {
    const host = addressHost(target.hostname);
    if (host.replace(/\.$/u, "") === appHost) break;
    const publicHost = ipaddr.isValid(host)
      ? isPublicAddress(host)
      : await resolvesPublicly(host);
    if (!publicHost || signal.aborted) break;

    // global_fetch_strictly_public checks the actual connection after DNS.
    const response = await fetch(target, {
      redirect: "manual",
      credentials: "omit",
      cache: "no-store",
      headers: { accept: "text/calendar, application/octet-stream;q=0.5" },
      signal,
    });
    if (response.status === 200) return readFeedBody(response, signal);
    void response.body?.cancel().catch(() => undefined);
    const location = response.headers.get("location");
    target =
      redirects.has(response.status) &&
      location &&
      location.length <= calendarFeedUrlLimit
        ? httpsFeedUrl(URL.parse(location, target))
        : null;
  }
  throw new Error("Could not download calendar.");
};

const downloadFeed = (source: string, appOrigin: string) => {
  const signal = AbortSignal.timeout(downloadTimeout);
  const timedOut = new Promise<never>((_, reject) =>
    signal.addEventListener("abort", () => reject(signal.reason), {
      once: true,
    }),
  );
  return Promise.race([requestFeed(source, appOrigin, signal), timedOut]);
};

// The calling Worker's traced binding request uses a fixed URL. Only this
// private Worker reads the feed URL from the body and performs the download.
export default {
  async fetch(request: Request) {
    if (request.method !== "POST") return new Response(null, { status: 405 });
    try {
      const { source, appOrigin } = (await request.json()) as {
        source: string;
        appOrigin: string;
      };
      return new Response(await downloadFeed(source, appOrigin));
    } catch {
      return new Response(null, { status: 502 });
    }
  },
};
