const SIGN_IN = "sign-in=1";

export function signingIn(url: URL): boolean {
  return url.search === `?${SIGN_IN}` || url.search.endsWith(`&${SIGN_IN}`);
}

export function keepShell(): void {
  const url = new URL(location.href);
  if (signingIn(url)) {
    url.search = url.search.slice(0, -SIGN_IN.length - 1);
    history.replaceState(history.state, "", url);
  }
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("/notifications.js").catch(() => {});
  }
}

export function signInAgain(): void {
  const url = new URL(location.href);
  url.search += `${url.search ? "&" : ""}${SIGN_IN}`;
  location.replace(url);
}
