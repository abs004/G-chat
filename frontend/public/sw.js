
/* G-Chat Service Worker */

// Take over as soon as possible: the fetch handler below is network-only and
// caches nothing, so activating promptly cannot serve stale app code.
self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("push", (event) => {
  let data = {};

  // Accept JSON payloads and plain-text test messages.
  if (event.data) {
    try {
      data = event.data.json();
    } catch {
      data = {
        title: "G-Chat",
        body: event.data.text() || "Someone is waiting to chat!",
        url: "/chat",
      };
    }
  }

  const notificationOptions = {
    body: data.body || "Someone is waiting to chat!",
    icon: data.icon || "/favicon-96x96.png",
    badge: data.badge || "/favicon-96x96.png",
    data: { url: data.url || "/chat" },
    vibrate: [200, 100, 200],
    requireInteraction: false,
    tag: data.tag || "gchat-match",
  };

  event.waitUntil(
    self.registration.showNotification(
      data.title || "G-Chat",
      notificationOptions
    )
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();

  event.waitUntil(
    (async () => {
      const targetUrl = new URL(
        event.notification.data?.url || "/chat",
        self.location.origin
      );

      // Only allow navigation within G-Chat's own origin.
      if (targetUrl.origin !== self.location.origin) {
        return;
      }

      const clientList = await clients.matchAll({
        type: "window",
        includeUncontrolled: true,
      });

      // Focus an existing G-Chat tab and navigate it to the chat page.
      for (const client of clientList) {
        if (client.url.startsWith(self.location.origin)) {
          if ("navigate" in client) {
            await client.navigate(targetUrl.href);
          }

          return client.focus();
        }
      }

      // No existing tab: open G-Chat.
      return clients.openWindow(targetUrl.href);
    })()
  );
});

// ── Fetch handler ────────────────────────────────────────────────────────────
// Chrome requires a fetch handler for installability. This one is a pure
// network pass-through: nothing is cached, and API + realtime socket traffic
// is explicitly left alone so auth, chats and games behave exactly as before.
self.addEventListener("fetch", (event) => {
  const { request } = event;

  // Only GET requests can be served from a fetch handler.
  if (request.method !== "GET") return;

  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }

  // Never intercept third-party requests (fonts, CDNs, …).
  if (url.origin !== self.location.origin) return;

  // Never intercept API or Socket.IO traffic. This covers the public
  // maintenance-status polling endpoint and every other API call, so none of
  // them can ever be served from a service-worker cache.
  if (
    url.pathname === "/api" ||
    url.pathname.startsWith("/api/") ||
    url.pathname === "/socket.io" ||
    url.pathname.startsWith("/socket.io/") ||
    url.pathname.startsWith("/socket")
  ) {
    return;
  }

  // Network-only. No precache, no runtime cache, no offline fallback.
  event.respondWith(fetch(request).catch(() => Response.error()));
});

