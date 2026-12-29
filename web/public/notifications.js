// The page's service worker: opens the page from the device, shows what the Worker pushes and opens the agent it is about.

const CACHE = "page";
/** What the Worker answers with the page (`src/web.ts`). */
const PAGE = /^\/(?:$|new$|scheduled$|standing$|usage$|settings(?:\/[a-z]+)?$|a\/)/;

const kept = async (path) =>
  (await caches.open(CACHE)).match(path, { ignoreSearch: true, ignoreVary: true });

/** Keeps the page in `answer` with every file it names, or stays with the one there is. */
async function keep(answer) {
  const html = await answer.clone().text();
  const files = /<meta name="files" content="([^"]+)"/.exec(html)?.[1].split(" ");
  if (files === undefined) {
    return;
  }
  const cache = await caches.open(CACHE);
  await Promise.all(
    files.map(async (file) => {
      if ((await kept(file)) === undefined) {
        // `add` refuses an answer that is no success.
        await cache.add(file);
      }
    }),
  );
  await cache.put("/", answer);
  const wanted = new Set(["/", ...files]);
  for (const request of await cache.keys()) {
    if (!wanted.has(new URL(request.url).pathname)) {
      await cache.delete(request, { ignoreVary: true });
    }
  }
}

/** The newest page, once all of it is on the device. */
async function newest(request) {
  const answer = await fetch(request);
  if (answer.ok) {
    await keep(answer.clone());
  }
  return answer;
}

self.addEventListener("install", () => self.skipWaiting());

self.addEventListener("activate", (event) => {
  event.waitUntil(
    // Without a connection, the page asks again when it is next opened.
    Promise.all([
      self.clients.claim(),
      newest(new Request("/", { redirect: "manual" })).catch(() => {}),
    ]),
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const { origin, pathname } = new URL(request.url);
  if (request.method !== "GET" || origin !== self.location.origin) {
    return;
  }
  if (request.mode === "navigate" ? PAGE.test(pathname) : pathname.startsWith("/assets/")) {
    const path = request.mode === "navigate" ? "/" : pathname;
    event.respondWith(kept(path).then((found) => found ?? fetch(request)));
  } else if (pathname === "/") {
    event.respondWith(newest(request));
  }
});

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
