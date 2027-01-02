const OPEN = "dialog:modal:not(.whole), .sheet:not([inert]), [role=dialog]:not([inert])";

let left: Element | undefined;

/** Where a finger would tap beside what is open over the page. What fills the page has no such place, but a way back. */
export function besideWhatIsOpen(): { x: number; y: number; name: string } | undefined {
  const surface = [...document.querySelectorAll(OPEN)].findLast((one) => one.checkVisibility());
  if (surface === undefined) {
    return undefined;
  }
  const box = surface.getBoundingClientRect();
  const spare = [
    { room: box.top, x: innerWidth / 2, y: box.top / 2 },
    { room: box.left, x: box.left / 2, y: innerHeight / 2 },
  ].find(({ room }) => room >= 24);
  if (spare === undefined) {
    return undefined;
  }
  left = surface;
  const { x, y } = spare;
  const heading = surface.querySelector("h2")?.textContent;
  return { x, y, name: surface.ariaLabel ?? heading ?? surface.className };
}

export async function leaves(within: number): Promise<boolean> {
  for (const until = performance.now() + within; performance.now() < until;) {
    if (left?.isConnected !== true || !left.checkVisibility()) {
      return true;
    }
    await new Promise((resolve) => {
      setTimeout(resolve, 50);
    });
  }
  return false;
}
