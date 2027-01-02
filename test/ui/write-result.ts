import { all, drawn, visible, text } from "./write-controls.ts";
import type { Mode } from "./write-screens.ts";

export const REFUSAL = "That change was refused.";
const wording: Partial<Record<Mode, string>> = {
  refused: REFUSAL,
  offline: "reach the server",
  timeout: "respond in time",
};
const pending =
  "[role=status], [aria-busy=true], .held, .toast, .sending, .leaving, .waiting, .starting, .working, .said[data-leaving], [data-pending], .starting-message";
const field = "input, textarea, select, [contenteditable=true]";
const local =
  "dialog, .item, .archived, .job-item, .questions, .approval, .around li, .row, .box, .settings-group, .portal";
const styleOf = (element: HTMLElement) => {
  const { color, backgroundColor, opacity } = getComputedStyle(element);
  return `${opacity} ${color} ${backgroundColor}`;
};
function valuesOf(group: ParentNode, form?: HTMLFormElement | null) {
  return all(field, group)
    .filter((one) => drawn(one) && (form === undefined || one.closest("form") === form))
    .flatMap((one) => {
      if (one.matches("[type=radio], [type=checkbox]") && !one.matches(":checked")) {
        return [];
      }
      const value = "value" in one && typeof one.value === "string" ? one.value : text(one);
      return value ? [value] : [];
    });
}
const pathIsNew = () => location.pathname === "/new";
const progress = () =>
  all(pending)
    .filter(visible)
    .map((element) => text(element) || element.ariaLabel);
const current = (element: HTMLElement) =>
  [
    element.ariaPressed,
    element.ariaChecked,
    element.ariaSelected,
    element.closest("select")?.value ?? "",
    text(element),
    element.ariaLabel,
  ].join(" ");

function staysPut(target: HTMLElement) {
  const affected =
    target.closest(".job-item, .group, .list, .settings-group") ?? target.closest(local) ?? target;
  const scroll = target.closest(".scroll");
  const anchors = all(
    "header.bar, .box, .filters, .settings-strip, .item-head, .slot-head, .archived-link, .portal iframe, .chat .again, .row > a",
  )
    .filter(
      (other) =>
        visible(other) &&
        !other.closest(".row") &&
        !affected.contains(other) &&
        !other.contains(affected) &&
        (other.closest(".scroll") !== scroll ||
          other.getBoundingClientRect().bottom < affected.getBoundingClientRect().top),
    )
    .map((other) => ({
      other,
      was: other.getBoundingClientRect(),
      scrolled: other.closest(".scroll")?.scrollTop ?? 0,
    }));
  const path = location.href;
  return () => {
    if (location.href !== path) {
      return undefined;
    }
    for (const { other, was, scrolled } of anchors) {
      if (other.isConnected && visible(other)) {
        const now = other.getBoundingClientRect();
        const around = other.closest(".scroll");
        const clamped = around
          ? Math.max(0, scrolled - (around.scrollHeight - around.clientHeight))
          : 0;
        const by = Math.round(Math.max(Math.abs(now.x - was.x), Math.abs(now.y - was.y - clamped)));
        // agent-default (not a user rule): 2026-12-30 — the same movement as in test:loads.
        if (by >= 4) {
          return `${other.classList[0]} moved ${by}px`;
        }
      }
    }
    return undefined;
  };
}

/** A task that was refused is kept in the list, which a phone goes back to as it is sent. */
const isInList = () => !pathIsNew() || document.body.innerText.includes("Not sent ");

/** Compared both before and after the page is allowed to read what changed. */
export function watch(target: HTMLElement) {
  const was = current(target);
  const style = styleOf(target);
  const group = target.closest<HTMLElement>(local);
  const fields = valuesOf(group ?? target, target.closest("form"));
  const row = group?.closest(".row")?.querySelector<HTMLElement>("[data-agent]")?.dataset["agent"];
  const retryAsNew = pathIsNew() && target.matches(".send");
  const wasShowing = new Set(progress());
  const path = location.href;
  const moved = staysPut(target);
  const active = () => target.isConnected && drawn(target);
  const still = () => active() && target.matches(":disabled, [aria-disabled=true]");
  const change = () =>
    active() && (current(target) !== was || (still() && styleOf(target) !== style));
  const says = () => progress().some((value) => !wasShowing.has(value));
  const composer = target.matches(".box .send") ? target.closest(".field") : null;
  const cleared = () => composer?.matches("[data-empty]:has([contenteditable=true])") === true;
  const view = () => {
    if (location.href !== path) {
      return location.pathname;
    }
    if (row !== undefined) {
      const current = document.querySelector(`[data-agent="${CSS.escape(row)}"]`)?.closest("li");
      return current
        ? JSON.stringify([
            current.dataset["flipSection"],
            current.dataset["flipMark"],
            all(".under-mouse button", current).map((button) => button.ariaLabel),
          ])
        : "gone";
    }
    const item = group?.closest<HTMLElement>(".item, .settings-group");
    if (item) {
      const block = item.closest<HTMLElement>("[data-part], .settings-group") ?? item;
      return JSON.stringify([
        all(".item-head, .fields label > span, .fields .does button, [role=status]", block).map(
          text,
        ),
        all("[aria-pressed=true],[aria-checked=true],:checked", block).map(current),
        active(),
      ]);
    }
    if (group?.matches(".portal")) {
      return group.querySelector("iframe")?.src;
    }
    return active() ? (cleared() ? "cleared" : current(target)) : "gone";
  };
  const before = view();
  return {
    heard: () => change() || says() || location.href !== path || !active(),
    working: () => change() || says(),
    again: () => active() && current(target) === was,
    moved,
    failed(mode: Mode): Array<string> {
      const errors: Array<string> = [];
      const needle = wording[mode];
      const waiting =
        mode !== "refused" && document.body.innerText.includes("Waiting for a connection");
      const notices = all("[role=alert], .notice, .failed, .toast, [role=status]").filter(visible);
      const message = notices.find((one) => needle && text(one).includes(needle));
      if (!message && !waiting) {
        errors.push(
          needle && document.body.innerText.includes(needle)
            ? "explanation is out of view"
            : "no explanation",
        );
      } else if (
        message &&
        group &&
        group.isConnected &&
        visible(target) &&
        !group.contains(message) &&
        !message.closest(".toast")
      ) {
        const rect = target.getBoundingClientRect();
        const notice = message.getBoundingClientRect();
        if (Math.abs(rect.y - notice.y) > innerHeight / 2) {
          errors.push("explanation far from the control");
        }
      }
      if (still() && !waiting) {
        errors.push("still disabled after failure");
      }
      if (!waiting && fields.length > 0 && !(retryAsNew && isInList())) {
        const kept = valuesOf(group?.isConnected ? group : document);
        if (!fields.every((value) => kept.includes(value))) {
          errors.push("what was entered was lost");
        }
      }
      return errors;
    },
    retryAsNew: () =>
      retryAsNew && isInList() && !document.body.innerText.includes("Waiting for a connection"),
    saved() {
      const immediate = view();
      return {
        pending:
          (still() && current(target) === was && !cleared()) ||
          (composer !== null &&
            location.href === path &&
            document.querySelector(".said[data-leaving]") !== null) ||
          document.querySelector(".toast[data-sending]") !== null,
        same: immediate === before,
        changed: () => view() !== before,
        reverted: () => immediate !== before && view() === before,
      };
    },
  };
}
