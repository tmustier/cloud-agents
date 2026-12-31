function listenButForRounds(
  this: Element,
  ...given: Parameters<EventTarget["addEventListener"]>
): void {
  const [type, listener, capture] = given;
  if (
    (type === "animationiteration" || type === "animationstart" || type === "animationend") &&
    typeof capture === "boolean" &&
    typeof listener === "function" &&
    listener.name.startsWith("bound ") &&
    Object.keys(this).some((key) => key.startsWith("_reactListening"))
  ) {
    return;
  }
  EventTarget.prototype.addEventListener.call(this, ...given);
}

let installed = false;

/**
 * Skips React's unused CSS animation listeners on the root and each portal. Even a start or end listener makes WebKit
 * wake for every round. React marks its containers before adding bound handlers for both capture and bubble.
 * https://github.com/facebook/react/blob/main/packages/react-dom-bindings/src/events/DOMPluginEventSystem.js
 * https://github.com/WebKit/WebKit/blob/main/Source/WebCore/animation/KeyframeEffect.cpp#L2897
 */
export function ignoreRounds(): void {
  if (installed) {
    return;
  }
  installed = true;
  Element.prototype.addEventListener = listenButForRounds;
}
