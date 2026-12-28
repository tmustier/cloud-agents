import { useEffect, useRef } from "react";

/** The cloud of the app's icon, which `public/icon.svg` and `icon.png` draw the same. */
function Cloud({ isHappy }: { isHappy: boolean }) {
  return (
    <svg viewBox="15 19 71 60" aria-hidden="true">
      <g fill="var(--cloud)">
        <circle cx="50" cy="51" r="21" />
        <circle cx="28" cy="53" r="13" />
        <circle cx="37" cy="36" r="13.5" />
        <circle cx="57" cy="33" r="14" />
        <circle cx="73" cy="46" r="13" />
        <circle cx="66" cy="63" r="13" />
        <circle cx="43" cy="66" r="13" />
      </g>
      <g className="look">
        {isHappy ? (
          <path
            d="M34.5 51q5.5-10 11 0M54.5 51q5.5-10 11 0"
            fill="none"
            stroke="var(--cloud-eyes)"
            strokeWidth="4.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        ) : (
          <g className="blink" fill="var(--cloud-eyes)">
            <circle cx="40" cy="48" r="5" />
            <circle cx="60" cy="48" r="5" />
          </g>
        )}
      </g>
    </svg>
  );
}

/** Where the text cursor is, when it is somewhere on screen. */
function caret(): { x: number; y: number } | undefined {
  const selection = document.getSelection();
  if (selection === null || selection.rangeCount === 0) {
    return undefined;
  }
  const { left, top, height } = selection.getRangeAt(0).getBoundingClientRect();
  return height === 0 ? undefined : { x: left, y: top };
}

/**
 * The cloud, looking over the edge of the card it stands before. Its eyes follow what is typed and the mouse; with
 * `isOff`, it hops up, glad.
 */
export function PeekingCloud({ isOff }: { isOff: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const lookAt = (at: { x: number; y: number } | undefined) => {
      const cloud = ref.current;
      if (cloud === null || at === undefined) {
        return;
      }
      const { left, top, width, height } = cloud.getBoundingClientRect();
      const x = at.x - (left + width / 2);
      const y = at.y - (top + height / 2);
      const far = Math.hypot(x, y) || 1;
      cloud.style.setProperty("--look-x", String(x / far));
      cloud.style.setProperty("--look-y", String(y / far));
    };
    const atCaret = () => lookAt(caret());
    const atMouse = ({ pointerType, clientX, clientY }: PointerEvent) => {
      if (pointerType === "mouse") {
        lookAt({ x: clientX, y: clientY });
      }
    };
    document.addEventListener("selectionchange", atCaret);
    window.addEventListener("pointermove", atMouse, { passive: true });
    return () => {
      document.removeEventListener("selectionchange", atCaret);
      window.removeEventListener("pointermove", atMouse);
    };
  }, []);
  return (
    <div ref={ref} className="peeking" data-off={isOff ? "" : undefined} aria-hidden="true">
      <Cloud isHappy={isOff} />
    </div>
  );
}
