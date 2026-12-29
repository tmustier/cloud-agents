/** Where the service worker (`public/notifications.js`) keeps the page and its files. */
const CACHE = "page";

/** Has the service worker keep the page on the device, so that it opens without a connection. */
export function keepShell(): void {
  if ("serviceWorker" in navigator) {
    // Without it the page opens as before, over the network.
    navigator.serviceWorker.register("/notifications.js").catch(() => {});
  }
}

/** Opens the page over the network, where Cloudflare Access asks for the sign-in: the one on the device never would. */
export async function signInAgain(): Promise<void> {
  if ("caches" in window) {
    const kept = await caches.open(CACHE);
    await kept.delete("/", { ignoreVary: true });
  }
  location.reload();
}
