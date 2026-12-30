const SIGN_IN = "sign-in=1";

/** A navigation that has to reach Cloudflare Access, even with a whole page on the device. */
export function signingIn(url: URL): boolean {
  return url.search === `?${SIGN_IN}` || url.search.endsWith(`&${SIGN_IN}`);
}

/** Has the service worker keep the page on the device, so that it opens without a connection. */
export function keepShell(): void {
  const url = new URL(location.href);
  if (signingIn(url)) {
    url.search = url.search.slice(0, -SIGN_IN.length - 1);
    history.replaceState(history.state, "", url);
  }
  if ("serviceWorker" in navigator) {
    // Without it the page opens as before, over the network.
    navigator.serviceWorker.register("/notifications.js").catch(() => {});
  }
}

/** Opens the page over the network without removing another tab's offline copy. */
export function signInAgain(): void {
  const url = new URL(location.href);
  url.search += `${url.search ? "&" : ""}${SIGN_IN}`;
  location.replace(url);
}
