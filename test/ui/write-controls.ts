import type { Control } from "./write-screens.ts";

export const pause = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

export const all = (selector: string, under: ParentNode = document): Array<HTMLElement> => [
  ...under.querySelectorAll<HTMLElement>(selector),
];
export const drawn = (one: HTMLElement) =>
  one.checkVisibility({ visibilityProperty: true }) &&
  one.closest("[inert], [aria-hidden=true]") === null;
export const visible = (one: HTMLElement) => {
  const r = one.getBoundingClientRect();
  return (
    r.top < innerHeight &&
    r.bottom > 0 &&
    r.left < innerWidth &&
    r.right > 0 &&
    drawn(one) &&
    one.checkVisibility({ opacityProperty: true })
  );
};
export const text = (one: HTMLElement) => one.innerText.trim().replaceAll(/\s+/g, " ");

// agent-default (not a user rule): 2026-12-30 — how long a preview may take to load, and the interval between checks.
export async function until(ready: () => boolean, ms = 6000): Promise<boolean> {
  const from = performance.now();
  while (!ready()) {
    if (performance.now() - from > ms) {
      return false;
    }
    await pause(25);
  }
  return true;
}

const BUTTONS =
  "button, summary, [role=button], [role=menuitem], [role=switch], [role=option], input:is([type=submit], [type=radio], [type=checkbox]), select";
const WORDS =
  "input:not([type]), input:is([type=text], [type=password], [type=email], [type=url], [type=tel], [type=number]), textarea";
const EXAMPLE = "juniper";
const values = new Map(
  Object.entries({
    tel: "+12025550168",
    email: "sample@example.org",
    "cc-number": "4242424242424242",
    "cc-exp": "12/39",
    "cc-csc": "123",
    "cc-name": "Sam Example",
    "postal-code": "10001",
    "country-name": "United States",
  }),
);
function sample(one: HTMLInputElement | HTMLTextAreaElement): string {
  const what = one.labels?.[0]?.innerText ?? "";
  if (one.inputMode === "decimal" || one.type === "number") {
    return "14";
  }
  if (one.type === "url" || one.placeholder.startsWith("https://")) {
    return "https://example.org/mcp";
  }
  if (what === "Hosts") {
    return "api.example.org";
  }
  if (what === "Header") {
    return "Authorization: Bearer {secret}";
  }
  return values.get(one.autocomplete) ?? values.get(one.type) ?? EXAMPLE;
}

/** React tracks what a script puts into a field separately from what the browser puts in it. */
function enter(one: HTMLInputElement | HTMLTextAreaElement, next: string) {
  const prototype =
    one.localName === "input" ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(one, next);
  one.dispatchEvent(new InputEvent("input", { bubbles: true, data: next }));
}

const filled = new WeakSet<HTMLElement>();
export async function fill() {
  for (const field of [
    ...document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(WORDS),
  ].filter(drawn)) {
    if (
      filled.has(field) ||
      field.matches(":disabled, :read-only, [type=search], [inputmode=search]") ||
      !field.closest("form, .fields, dialog") ||
      field.closest(".palette")
    ) {
      continue;
    }
    filled.add(field);
    enter(field, sample(field));
    await Promise.resolve();
  }
  await pause(25);
}

export function compose() {
  const box = all(".box [contenteditable]").find(drawn);
  if (box === undefined) {
    throw new Error("No message box");
  }
  box.focus();
  document.execCommand("insertText", false, "Send juniper seeds");
}

function heading(one: HTMLElement) {
  const item = one.closest<HTMLElement>(".item");
  const dialog = one.closest<HTMLElement>("dialog");
  const group = one.closest<HTMLElement>("[data-part]")?.dataset["part"];
  return [group, item?.ariaLabel, dialog?.ariaLabel].filter(Boolean).join(" / ");
}

const nameOf = (one: HTMLElement) => {
  if (one.matches(".item-head[aria-expanded]")) {
    return one.closest(".item")?.ariaLabel ?? text(one);
  }
  if (one.matches(".slot-head")) {
    return one.closest("[role=group]")?.ariaLabel ?? text(one);
  }
  if (one.matches("select,input,[role=switch]")) {
    return (
      (one.closest("label")?.querySelector("strong") ?? one.closest("label")?.querySelector("span"))
        ?.textContent ??
      one.ariaLabel ??
      "Switch"
    );
  }
  return one.ariaLabel ?? (text(one) || one.title || one.classList[0] || one.localName);
};

function control(one: HTMLElement): Control {
  const label = nameOf(one).replaceAll(/\s+/g, " ").trim().slice(0, 65);
  const place = one.closest(".focus")
    ? "Focus"
    : one.closest(".sheet")
      ? "Sheet"
      : one.closest(".usage")
        ? "Cost"
        : one.closest(".job-details")
          ? "Schedule"
          : one.closest(".menu")
            ? "Menu"
            : one.closest(".list")
              ? "List"
              : (one.closest(".questions")?.ariaLabel ?? "");
  const parent = one.parentElement;
  const form = one.matches("[type=submit]") ? one.closest("form") : null;
  const kind = [
    place,
    one.matches(".pick-row, .tools .icon, .send, [aria-label=More]")
      ? [
          location.pathname === "/new" || one.matches(".send, [aria-label=More]")
            ? location.pathname
            : "chat",
          innerWidth,
        ]
      : "",
    heading(one),
    form
      ? all("input, textarea, select", form)
          .map((field) => field.getAttribute("type") ?? field.localName)
          .join("/")
      : "",
    parent?.classList[0],
    one.localName,
    one.classList[0],
    one.getAttribute("role"),
    one.closest(".agent-side, .row, .chat-body, .modal, .box")?.classList[0],
  ];
  const action = one.closest(".under-mouse, .behind")
    ? label.split(":")[0]
    : one.closest(".directory .service") && label.startsWith("Connect ")
      ? /^Connect (?:Gmail|Notion|Monaco)$/.test(label)
        ? label
        : "Connect service"
      : one.matches(".pick-row")
        ? one.classList.contains("provider-row")
          ? "Provider"
          : (one.closest(".picker-list")?.ariaLabel ?? "Pick")
        : one.closest(".levels")
          ? one.parentElement?.ariaLabel
          : one.matches(".slot-head, .job-item summary")
            ? label
            : label.replace(/^Rename .+/, "Rename one").replaceAll(/\d+:\d+/g, "time");
  return { key: [...kind, action].join("|"), label };
}

const purelyLocal = [
  ".picker-tabs button",
  ".filters button",
  ".project-strip button",
  ".group h2 button",
  ".list button.started",
  ".acts button:not(.edit)",
  ".days button",
  ".list .new",
  ".hero button",
  ".hand-back button",
  ".image-grid-module_item",
  ".slippy button",
  ".made button",
  ".views button",
  ".letter-preview",
  ".copy",
  ".toast button[aria-label='Dismiss']",
  ".chat [aria-label='Scroll to the end']",
  "button[data-menu-button]",
  ".usage tr button.link:not(.choose)",
  ".cover button",
  ".palette button",
  ".nav button",
  ".rows summary.aside:not(:has(.job))",
  ".focus .pager button",
  ".setup-room .levels button",
  ".settings-strip button",
  "[aria-label='Search']",
  ".list .search",
  ".list button:has(kbd)",
  ".list .search-results button",
  "[aria-label='Back']",
  "[aria-label^='All threads']",
  "[aria-label='New thread']",
  "[aria-label='Copy address']",
  "[aria-label='Show all']",
  "[aria-label='Fit all places']",
].join(",");
const native =
  /^(?:Desktop$|Terminal$|Use the desktop instead|Open desktop|Wake desktop|Start voice|Dictate|Record voice|Attach files|Read .* aloud|Share or save|Download|Show my location|Play a sample|Turn on$)/;

export function candidates(unknown: Array<string>) {
  const modal = document.querySelector("dialog[open]");
  const choices = new Map<string, { control: Control; element: HTMLElement }>();
  for (const one of all(BUTTONS)) {
    if (
      (modal && !modal.contains(one)) ||
      (location.pathname !== "/" && one.closest(".list")) ||
      (!drawn(one) && !one.closest(".under-mouse")) ||
      one.matches(purelyLocal) ||
      one.matches("[type=radio]:checked, [aria-current=page], [aria-selected=true]")
    ) {
      continue;
    }
    const { label, key } = control(one);
    if (one.matches(":disabled,[aria-disabled=true]") || native.test(label)) {
      unknown.push(
        `${heading(one)} ${label} (${native.test(label) ? "device" : "disabled"})`.trim(),
      );
      continue;
    }
    if (!choices.has(key)) {
      choices.set(key, { control: { label, key }, element: one });
    }
  }
  return choices;
}

export function press(one: HTMLElement) {
  if (one.matches(":disabled, [inert] *")) {
    return;
  }
  const select = one.closest("select");
  if (select) {
    select.selectedIndex = (select.selectedIndex + 1) % select.options.length;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  } else {
    one.click();
  }
}

export function go(path: string) {
  history.pushState(null, "", path);
  window.dispatchEvent(new PopStateEvent("popstate"));
}
