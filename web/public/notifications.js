// The page's service worker: opens the page from the device, shows what the Worker pushes and opens the agent it is about.

const CACHE = "page";
/** What the Worker answers with the page (`src/web.ts`). */
const PAGE = /^\/(?:$|new$|focus$|archive$|scheduled$|standing$|usage$|settings(?:\/[a-z]+)?$|a\/)/;

const kept = async (path) =>
  (await caches.open(CACHE)).match(path, { ignoreSearch: true, ignoreVary: true });

const filesOf = (html) => /<meta name="files" content="([^"]+)"/.exec(html)?.[1].split(" ");

/** The page on the device, if every file it names is there too. */
async function wholePage() {
  const page = await kept("/");
  const files = filesOf((await page?.clone().text()) ?? "");
  const paths = new Set(
    (await (await caches.open(CACHE)).keys()).map(({ url }) => new URL(url).pathname),
  );
  return files?.every((file) => paths.has(file)) ? page : undefined;
}

/** Keeps the page in `answer` with every file it names, or stays with the one there is. */
async function keep(answer) {
  const files = filesOf(await answer.clone().text());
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

/** One at a time, as each takes away the files that its page doesn't name. */
let keeping = Promise.resolve();

/** The newest page, once all of it is on the device. */
async function newest(request) {
  const answer = await fetch(request);
  if (answer.ok) {
    const copy = answer.clone();
    const work = keeping.then(() => keep(copy));
    keeping = work.catch(() => {});
    await work;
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
  if (request.mode === "navigate") {
    if (PAGE.test(pathname)) {
      event.respondWith(wholePage().then((page) => page ?? fetch(request)));
    }
  } else if (pathname.startsWith("/assets/")) {
    event.respondWith(kept(pathname).then((found) => found ?? fetch(request)));
  } else if (pathname === "/") {
    event.respondWith(newest(request));
  }
});

/** Puts how many agents need their owner on the app's icon, where the system has room for a number. */
async function badge(needing) {
  if (typeof needing === "number" && "setAppBadge" in self.navigator) {
    // Refused while the app is not installed or may not notify.
    await self.navigator.setAppBadge(needing).catch(() => {});
  }
}

self.addEventListener("push", (event) => {
  const said = event.data === null ? {} : event.data.json();
  event.waitUntil(
    Promise.all([
      self.registration.showNotification(said.title ?? "Agents", {
        body: said.body ?? "",
        tag: said.tag,
        icon: "/icon.png",
        data: { url: said.url ?? "/" },
      }),
      badge(said.needing),
    ]),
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
