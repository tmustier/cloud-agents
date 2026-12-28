// The page's service worker: shows what the Worker pushes and opens the agent it is about.

self.addEventListener("push", (event) => {
  const said = event.data === null ? {} : event.data.json();
  event.waitUntil(
    self.registration.showNotification(said.title ?? "Agents", {
      body: said.body ?? "",
      tag: said.tag,
      icon: "/icon.png",
      data: { url: said.url ?? "/" },
    }),
  );
});

async function open(url) {
  const pages = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  const page = pages.find((client) => new URL(client.url).pathname === url) ?? pages[0];
  if (page === undefined) {
    await self.clients.openWindow(url);
    return;
  }
  try {
    await page.focus();
    page.postMessage({ open: url });
  } catch {
    await self.clients.openWindow(url);
  }
}

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(open(event.notification.data?.url ?? "/"));
});
