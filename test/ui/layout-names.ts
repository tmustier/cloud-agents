const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

const names = [
  "a[data-agent] .name",
  ".started-row .name",
  ".archived-link .name",
  ".sub .name",
  ".answer-card .name",
  ".agent-link",
  ".agent-chip[data-status]",
  ".agent .title h1",
  ".sheet .name",
  ".focus-card .who b",
  ".palette .result > :first-child",
  ".filters[aria-label=Projects] button",
];

/** Check the page's own labels, not IDs in messages, code, file names or link destinations. */
export function checkNames(): Array<string> {
  const found: Array<string> = [];
  function check(node: HTMLElement, where: string) {
    if (!node.checkVisibility({ visibilityProperty: true })) {
      return;
    }
    const text = node.innerText.trim();
    const path = node.closest("a")?.getAttribute("href");
    const id = path?.match(/^\/a\/([^/#]+)/)?.[1];
    const label = path ? `${where} (${path})` : where;
    if (!text) {
      found.push(`Blank name in ${label}`);
    } else if (uuid.test(text) || text === id || (id && uuid.test(id) && text === id.slice(0, 8))) {
      found.push(`ID instead of a name in ${label}: ${text}`);
    }
  }
  for (const selector of names) {
    for (const node of document.querySelectorAll<HTMLElement>(selector)) {
      check(node, selector);
    }
  }
  for (const table of document.querySelectorAll("table")) {
    if (!table.closest(".used") || table.closest("[aria-hidden=true]")) {
      continue;
    }
    const kind = table.querySelector("thead th")?.textContent;
    if (kind === "Agent" || kind === "Project") {
      for (const row of table.querySelectorAll<HTMLElement>("th[scope=row]")) {
        check(row.querySelector<HTMLElement>("a, button:not(.quiet)") ?? row, `${kind} table`);
      }
    }
  }
  return found;
}
