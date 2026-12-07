const offlineCache = "oneapp-offline-v1";
self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(offlineCache)
      .then((cache) => cache.addAll(["/offline.html"]))
      .then(() => self.skipWaiting()),
  );
});
self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys())
        if (key.startsWith("oneapp-offline-") && key !== offlineCache)
          await caches.delete(key);
      await self.clients.claim();
    })(),
  );
});
self.addEventListener("fetch", (event) => {
  if (
    event.request.mode !== "navigate" ||
    event.request.method !== "GET" ||
    new URL(event.request.url).origin !== self.location.origin
  )
    return;
  // Never store the app, mail, attachments or authenticated API responses.
  event.respondWith(
    fetch(event.request).catch(
      async () =>
        (await caches.match("/offline.html")) ??
        new Response("You’re offline. Connect and reload to open Orumai.", {
          status: 503,
          headers: { "content-type": "text/plain" },
        }),
    ),
  );
});
const calendarPath = "/app/calendar";
// Keep the event and occurrence formats in sync with calendar-contract.ts.
const calendarEventPath =
  /^\/app\/calendar\/event\/[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}(?:\/\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}Z?)?)?$/u;
const destination = (value, calendar) => {
  const origin = self.location.origin;
  try {
    const url = new URL(value, origin);
    if (url.origin === origin) {
      if (calendar) {
        const exact = origin + url.pathname;
        if (
          calendarEventPath.test(url.pathname) &&
          (value === url.pathname || value === exact)
        )
          return exact;
      } else if (
        (url.pathname === calendarPath ||
          /^\/app\/mail\/all\/received\/[^/]+$/.test(url.pathname)) &&
        !url.search &&
        !url.hash
      )
        return url.href;
    }
  } catch {}
  return origin + (calendar ? calendarPath : "/app/mail");
};
self.addEventListener("push", (event) => {
  let payload = {};
  try {
    payload = event.data?.json() ?? {};
  } catch {}
  const calendar = payload?.type === "calendar";
  event.waitUntil(
    self.registration.showNotification(
      calendar ? "Calendar reminder" : "New mail",
      {
        body: calendar
          ? "Open Orumai to see your schedule."
          : "Open Orumai to read your message.",
        icon: "/app-icon-192.png",
        tag:
          typeof payload?.tag === "string"
            ? payload.tag.slice(0, 200)
            : calendar
              ? "oneapp-calendar"
              : "oneapp-new-mail",
        data: {
          url: destination(payload?.url, calendar),
          ...(calendar ? { type: "calendar" } : {}),
        },
      },
    ),
  );
});
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const data = event.notification.data;
  const url = destination(data?.url, data?.type === "calendar");
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({
        type: "window",
        includeUncontrolled: true,
      });
      const existing =
        windows.find((client) => client.url === url) ??
        windows.find((client) => {
          const page = new URL(client.url);
          return (
            page.origin === self.location.origin &&
            (page.pathname === "/app" || page.pathname.startsWith("/app/"))
          );
        });
      if (existing) {
        try {
          const client =
            existing.url === url ? existing : await existing.navigate(url);
          if (client) {
            await client.focus();
            return;
          }
        } catch {}
      }
      await self.clients.openWindow(url);
    })(),
  );
});
