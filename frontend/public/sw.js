
/* G-Chat Service Worker */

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
