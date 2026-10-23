// ── G-Chat Service Worker ─────────────────────────────────────────────────────
// Handles incoming push events and notification click actions.

self.addEventListener("push", (event) => {
  const data = event.data?.json() ?? {};
  event.waitUntil(
    self.registration.showNotification(data.title || "G-Chat", {
      body: data.body || "Someone is waiting to chat!",
      icon: data.icon || "/favicon-96x96.png",
      badge: data.badge || "/favicon-96x96.png",
      data: { url: data.url || "/" },
      vibrate: [200, 100, 200],
      requireInteraction: false,
      // Using a fixed tag collapses repeated notifications into one,
      // preventing the user from being spammed while already online.
      tag: "gchat-match",
    })
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(
    clients
      .matchAll({ type: "window", includeUncontrolled: true })
      .then((clientList) => {
        // If the app is already open in a tab, focus it
        for (const client of clientList) {
          if (client.url.includes(self.location.origin) && "focus" in client) {
            return client.focus();
          }
        }
        // Otherwise open a new window at the target URL
        if (clients.openWindow) {
          return clients.openWindow(event.notification.data?.url || "/");
        }
      })
  );
});
