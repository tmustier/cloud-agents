// https://www.w3.org/TR/WCAG22/#contrast-minimum
function luminance(pixels: Uint8ClampedArray, start: number): number {
  const linear = (at: number) => {
    const value = (pixels[start + at] ?? 0) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(0) + 0.7152 * linear(1) + 0.0722 * linear(2);
}

function keyframed(effect: AnimationEffect | null): effect is KeyframeEffect {
  return effect !== null && "getKeyframes" in effect;
}

/** Contrast of text, field values and hints on solid CSS backgrounds. The two pixels are ink and paper. */
export function checkContrast(): Array<string> {
  const paint = new OffscreenCanvas(2, 1).getContext("2d", { willReadFrequently: true });
  if (paint === null) {
    throw new Error("Could not make a canvas to measure contrast");
  }
  const changing = new Set<Element>();
  for (const { effect, playState } of document.getAnimations()) {
    if (
      playState === "running" &&
      keyframed(effect) &&
      effect.target !== null &&
      effect
        .getKeyframes()
        .some((frame) => "opacity" in frame || "color" in frame || "backgroundColor" in frame)
    ) {
      changing.add(effect.target);
    }
  }

  type Layer = { background: string; opacity: number; image: boolean };
  const stacks = new Map<HTMLElement, Array<Layer> | null>();
  function behind(node: HTMLElement | null): Array<Layer> | null {
    if (node === null) {
      return [];
    }
    const known = stacks.get(node);
    if (known !== undefined) {
      return known;
    }
    const outer = behind(node.parentElement);
    const style = getComputedStyle(node);
    const background = style.backgroundColor;
    const opacity = Number(style.opacity);
    const image = style.backgroundImage !== "none";
    let layers = outer;
    if (
      outer === null ||
      changing.has(node) ||
      style.mixBlendMode !== "normal" ||
      style.filter !== "none"
    ) {
      layers = null;
    } else if (opacity !== 1 || image || background !== "rgba(0, 0, 0, 0)") {
      layers = [{ background, opacity, image }, ...outer];
    }
    stacks.set(node, layers);
    return layers;
  }

  const seen = new Set<string>();
  const failures: Array<string> = [];
  const check = (el: HTMLElement, sample: string, placeholder = false) => {
    if (
      !el.checkVisibility({
        visibilityProperty: true,
        opacityProperty: true,
        contentVisibilityAuto: true,
      }) ||
      el.closest(
        ":disabled, [aria-disabled=true], [inert], .views > .view:not([aria-current=true])",
      ) !== null
    ) {
      return;
    }
    const layers = behind(el);
    if (layers === null) {
      return;
    }
    const style = getComputedStyle(el, placeholder ? "::placeholder" : null);
    const large =
      Number.parseFloat(style.fontSize) >= ((Number(style.fontWeight) >= 700 ? 14 : 18) * 96) / 72;
    // agent-default (not a user rule): 2026-12-30 — WCAG AA, including the large type exception.
    const minimum = large ? 3 : 4.5;
    const ink = style.webkitTextFillColor;
    // Elanor’s SearchableDropdown draws the hint beside the input, hiding its native copy.
    if (
      placeholder &&
      ink === "rgba(0, 0, 0, 0)" &&
      el.parentElement?.innerText.trim() === sample
    ) {
      return;
    }
    const alpha = placeholder ? Number(style.opacity) : 1;
    const key = JSON.stringify([ink, alpha, minimum, layers]);
    if (seen.has(key)) {
      return;
    }
    seen.add(key);
    paint.clearRect(0, 0, 2, 1);
    paint.globalCompositeOperation = "source-over";
    paint.fillStyle = ink;
    paint.globalAlpha = alpha;
    paint.fillRect(0, 0, 1, 1);
    paint.globalAlpha = 1;
    for (const { background, opacity, image } of layers) {
      if (image && paint.getImageData(1, 0, 1, 1).data[3] !== 255) {
        return;
      }
      paint.globalCompositeOperation = "destination-over";
      paint.fillStyle = background;
      paint.fillRect(0, 0, 2, 1);
      if (opacity !== 1) {
        paint.globalCompositeOperation = "destination-in";
        paint.fillStyle = `rgba(0,0,0,${opacity})`;
        paint.fillRect(0, 0, 2, 1);
      }
    }
    const { data } = paint.getImageData(0, 0, 2, 1);
    if (data[7] !== 255) {
      return;
    }
    const first = luminance(data, 0);
    const second = luminance(data, 4);
    const ratio = (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
    if (ratio < minimum) {
      const where =
        [el.localName, ...el.classList].join(".") + (placeholder ? "::placeholder" : "");
      const what = sample.replaceAll(/\s+/g, " ").slice(0, 40);
      failures.push(
        `${where} “${what}” has contrast ${ratio.toFixed(2)}:1 (needs ${minimum}:1), rgb(${data.slice(0, 3)}) on rgb(${data.slice(4, 7)})`,
      );
    }
  };

  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    const el = node.parentElement;
    const sample = node.textContent?.trim();
    if (el !== null && sample && !el.matches("script, style, textarea, option, svg *")) {
      check(el, sample);
    }
  }
  for (const el of document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
    "input, textarea",
  )) {
    if (el.matches(":placeholder-shown")) {
      check(el, el.placeholder, true);
    } else if (el.value && !el.matches("[type=checkbox],[type=radio],[type=range]")) {
      check(el, el.ariaLabel ?? "value");
    }
  }
  return failures;
}
