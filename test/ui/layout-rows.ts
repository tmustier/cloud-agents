const visible = (node: Element) =>
  node.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
  node.closest("[inert], [aria-hidden=true]") === null;

const left = (node: Element) => node.getBoundingClientRect().left;
const right = (node: Element) => node.getBoundingClientRect().right;

/** The amount left sits inside the stroke, even when it has three digits. */
function rings(errors: Set<string>) {
  const range = new Range();
  for (const digits of document.querySelectorAll(".ring > span")) {
    if (!visible(digits)) {
      continue;
    }
    const circle = digits.parentElement?.querySelector("circle");
    if (!circle) {
      errors.add("Missing usage ring");
      continue;
    }
    range.selectNodeContents(digits);
    const text = range.getBoundingClientRect();
    const arc = circle.getBoundingClientRect();
    const stroke =
      (Number.parseFloat(getComputedStyle(circle).strokeWidth) * arc.width) /
      (2 * circle.r.baseVal.value);
    if (text.left < arc.left + stroke / 2 || text.right > arc.right - stroke / 2) {
      errors.add(
        `“${digits.textContent}” (${Math.round(text.width)} px) reaches the usage ring (${Math.round(arc.width - stroke)} px inside)`,
      );
    }
  }
}

/** Compare repeated labels with their peers, not a screenshot, so size and position can change together. */
export function checkRows(): Array<string> {
  const errors = new Set<string>();
  function compare(selector: string, at: (node: Element) => number, fonts = true) {
    const all = [...document.querySelectorAll(selector)].filter(visible);
    const first = all[0];
    if (!first) {
      return;
    }
    const x = at(first);
    const font = getComputedStyle(first).fontSize;
    for (const item of all) {
      if (Math.abs(at(item) - x) > 1) {
        errors.add(`${selector}: columns at ${Math.round(x)} and ${Math.round(at(item))}`);
      }
      if (fonts && getComputedStyle(item).fontSize !== font) {
        errors.add(`${selector}: type sizes ${font} and ${getComputedStyle(item).fontSize}`);
      }
    }
  }
  for (const selector of [
    ".list .group > ul > li > .row > a > .name",
    ".list .group > ul > li > .row > a > .line",
    ".started-row > .name",
    ".started-row > .line",
    ".settings-part > h2",
    ".scheduled .slot-head time, .scheduled .now time",
    ".archived .name",
    ".file > summary .path",
  ]) {
    compare(selector, left);
  }
  compare(".list .group .marks > .sign:last-child, .list .row > a > .sign", right, false);
  compare(".started-row > time", right);
  compare(".scheduled .day .mark", left, false);
  for (const agent of document.querySelectorAll(".row > a, .started-row")) {
    const name = agent.querySelector(".name");
    const line = agent.querySelector(".line");
    if (
      name &&
      line &&
      visible(name) &&
      visible(line) &&
      name.getBoundingClientRect().bottom > line.getBoundingClientRect().top + 1
    ) {
      errors.add(`Subtitle overlaps “${name.textContent.slice(0, 32)}”`);
    }
  }
  for (const report of document.querySelectorAll(".chat > .scroll, .list > .scroll, .usage-body")) {
    if (visible(report) && report.scrollWidth > report.clientWidth + 1) {
      errors.add(
        `Content pushes the whole ${report.parentElement?.className} page sideways (${report.scrollWidth} px in ${report.clientWidth} px)`,
      );
    }
  }
  const index = document.querySelector(".settings-index");
  const current = index?.querySelector("[aria-current]");
  if (index && current && visible(current)) {
    const item = current.getBoundingClientRect();
    const area = index.getBoundingClientRect();
    if (item.top < area.top - 1 || item.bottom > Math.min(innerHeight, area.bottom) + 1) {
      errors.add(`The Settings index lost the part being read: “${current.textContent}”`);
    }
  }
  for (const link of document.querySelectorAll(".answer a[href]:not(.agent-chip)")) {
    const parent = link.parentElement;
    if (
      parent &&
      visible(link) &&
      getComputedStyle(link).fontSize !== getComputedStyle(parent).fontSize
    ) {
      errors.add(
        `Link “${link.textContent.slice(0, 32)}” and the words around it are different sizes`,
      );
    }
  }
  const range = new Range();
  for (const label of document.querySelectorAll(
    ".item-head:has(> .switches) > .what, .switches button",
  )) {
    if (visible(label) && !/\s/.test(label.textContent.trim())) {
      range.selectNodeContents(label);
      if (range.getClientRects().length > 1) {
        errors.add(`Switch label “${label.textContent}” breaks in the middle of a word`);
      }
    }
  }
  for (const cell of document.querySelectorAll(".answer :is(th, td)")) {
    const said = cell.firstChild;
    if (!visible(cell) || said?.nodeType !== Node.TEXT_NODE) {
      continue;
    }
    for (const word of (said.nodeValue ?? "").matchAll(/[a-z]{2,16}/gi)) {
      range.setStart(said, word.index);
      range.setEnd(said, word.index + word[0].length);
      if (range.getClientRects().length > 1) {
        errors.add(`“${word[0]}” in a table of an answer breaks in the middle`);
      }
    }
  }
  for (const table of document.querySelectorAll("table")) {
    if (!visible(table) || !table.closest(".used")) {
      continue;
    }
    const port = table.parentElement;
    if (
      port &&
      table.offsetWidth > port.clientWidth + 1 &&
      (!/auto|scroll/.test(getComputedStyle(port).overflowX) ||
        getComputedStyle(port).maskImage === "none")
    ) {
      errors.add("Wide figures need to scroll with a sign that there is more");
    }
    const title = table.querySelector("thead th");
    if (title && !title.textContent.includes(" ")) {
      range.selectNodeContents(title);
      if (range.getClientRects().length > 1) {
        errors.add(`No room for “${title.textContent}” at the head of its column`);
      }
    }
    const headers = [...table.querySelectorAll("thead th")];
    for (const cell of table.querySelectorAll("td")) {
      if (!visible(cell)) {
        continue;
      }
      const header = headers[cell.cellIndex];
      if (!header || !visible(header)) {
        errors.add(`No heading above “${cell.textContent}”`);
        continue;
      }
      range.selectNodeContents(cell);
      const edge = range.getBoundingClientRect().right;
      range.selectNodeContents(header);
      if (Math.abs(range.getBoundingClientRect().right - edge) > 1) {
        errors.add(`“${cell.textContent}” out of line with “${header.textContent}”`);
      }
    }
  }
  rings(errors);
  return [...errors];
}
