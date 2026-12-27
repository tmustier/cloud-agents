---
name: visual-verify
description: Verify visual changes by rendering them and looking at the result before claiming done. Use after any change to visual output (HTML, CSS, JSX/TSX, PDF generation, email templates, one-pagers), or when the user asks "does this look right?", wants a design review, or gives a reference to match. Not for backend, config or other non-rendered changes.
---

# Visual Verify

Reading the code is not verification. Render the change, screenshot it and look at the screenshot. The rendered page is the evidence, not your own account of what you changed. When a check fails, suspect how you captured it before the code.

Fix what you find and check again. Report to the user only what you can't resolve, and keep a routine pass to a line or two.

## Capture

`agent-browser` drives the Chrome on your sandbox's desktop. Serve the page, or open a `file://` URL:

```bash
agent-browser tab new http://localhost:3000
agent-browser set viewport 1440 900
agent-browser wait --load networkidle
agent-browser screenshot /tmp/vv.png
agent-browser scrollintoview "#changed" && agent-browser screenshot "#changed" /tmp/vv-detail.png
```

Then read the PNGs with the read tool, which takes pictures up to 2000×2000: crop a longer one, and give `set viewport` a scale of 2 (`375 812 2`) only for close-ups and phones. Always give `screenshot` an absolute path. Take the changed element up close as well as the whole viewport, so you see both the detail and what it did to the page around it. Keep the server running in the background (`setsid npm run dev >/tmp/dev.log 2>&1 </dev/null &`).

- **Sizes:** desktop 1440×900 by default. Tables and grids also at 1024×768. When responsive layout matters, tablet 768×1024 and mobile 375×812, then reload so media queries apply.
- **Dark mode:** `agent-browser set media dark`.
- **PDFs and Office files:** `pdftoppm -r 100 -png file.pdf /tmp/page`, after `soffice --headless --convert-to pdf` for Office files. Compare a PDF with the HTML it came from: fonts, spacing and page breaks often differ.
- **Programs with a window:** run `desktop` once, start the program in the background, then `grim /tmp/desktop.png` for the whole screen. `cua-driver` clicks, types and scrolls in it to reach the state to check.
- **References:** screenshot the reference at the same size, or use the image the user gave, and list the differences by visual impact.

When done, `agent-browser set viewport 1280 713 1` and close the tab, so the desktop is as you found it.

## Check what screenshots hide

Run this on every pass with `agent-browser eval --stdin <<'JS'`:

```js
JSON.stringify({
  fonts: [...document.fonts].filter(f => f.status === 'loaded').map(f => f.family + ' ' + f.weight).slice(0, 10),
  fontFamily: getComputedStyle(document.body).fontFamily,
  brokenImages: [...document.images].filter(i => i.complete && !i.naturalWidth).map(i => i.src).slice(0, 10),
  hoverRules: [...document.styleSheets].flatMap(s => { try { return [...s.cssRules] } catch { return [] } })
    .filter(r => /:hover|:focus/.test(r.selectorText ?? '')).length,
})
```

No loaded fonts or a generic `fontFamily` means web fonts failed. `brokenImages` lists bad paths. Zero hover and focus rules on a page with buttons or links means interactive states are missing.

If the project has a `.visual-context.md`, read it for project-specific standards.
