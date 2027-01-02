import {
  all,
  drawn,
  candidates,
  compose,
  fill,
  go,
  pause,
  press,
  until,
} from "./write-controls.ts";
import { REFUSAL, watch } from "./write-result.ts";
import type { Control, Mode, Observation, Opening } from "./write-screens.ts";

// agent-default (not a user rule): 2026-12-30 — allow the preview to paint, including lazy screens and transitions.
const QUIET = 125;
const RESPONSE = 100;
const LATER = 300;
const wait = window.setTimeout.bind(window);
const timeout = AbortSignal.timeout.bind(AbortSignal);
const real = window.fetch;
const errors: Array<string> = [];
let inFlight = 0;
let last = performance.now();
let probe: ReturnType<typeof intercept> | undefined;
let replaying = false;
window.addEventListener("error", (event) => errors.push(event.message));
window.addEventListener("unhandledrejection", (event) => errors.push(String(event.reason)));

function intercept(mode: Mode, label: string) {
  const delays = new Set<AbortController>();
  const requests: Array<string> = [];
  const held = Promise.withResolvers<void>();
  const older = Promise.withResolvers<void>();
  const reads = Promise.withResolvers<void>();
  let waiting = true;
  const broken: Array<string> = [];
  let active = 0;
  let retrying = false;
  let initial: string | undefined;
  let retried: string | undefined;
  let aborted = false;
  return {
    answer() {
      waiting = false;
      held.resolve();
    },
    older,
    reads,
    requests,
    delays,
    broken,
    answered: () => active === 0,
    expired: () => aborted,
    async retries(button: HTMLElement) {
      retrying = true;
      press(button);
      return (await until(() => retried !== undefined)) && retried === initial;
    },
    async handle(input: RequestInfo | URL, init: RequestInit, method: string, path: string) {
      if (method === "GET") {
        if (
          mode === "saved" &&
          requests.length > 0 &&
          path !== "/whoami" &&
          !path.endsWith("/stream")
        ) {
          const gate = waiting ? older : reads;
          const answer = await real(input, init);
          await gate.promise;
          return answer;
        }
        return real(input, init);
      }
      if (
        path.startsWith("/drafts/") ||
        (path === "/app-events" && method === "POST") ||
        (path.endsWith("/seen") && !/^(?:Read|Unread|Mark as unread|Got it)/.test(label))
      ) {
        return real(input, init);
      }
      active++;
      try {
        const signature = `${method} ${path} ${typeof init.body === "string" ? init.body.replaceAll(/"heldFor":\d+/g, '"heldFor":0') : ""}`;
        if (retrying) {
          retried = signature;
          return Response.json({ error: REFUSAL }, { status: 409 });
        }
        initial ??= signature;
        requests.push(`${method} ${path}`);
        if (mode === "timeout") {
          const { signal } = init;
          if (!signal) {
            throw new Error("No deadline on this write");
          }
          await new Promise<void>((resolve) => {
            if (signal.aborted) {
              resolve();
            } else {
              signal.addEventListener("abort", () => resolve(), { once: true });
            }
          });
          aborted = true;
          signal.throwIfAborted();
        }
        await held.promise;
        if (mode === "refused") {
          return Response.json({ error: REFUSAL }, { status: 409 });
        }
        if (mode === "offline") {
          throw new TypeError("Failed to fetch");
        }
        const answer = await real(input, init);
        if (path.startsWith("/connectors/") && /\/(sign-in|accounts)$/.test(path) && answer.ok) {
          const body: unknown = await answer.clone().json();
          if (body !== null && typeof body === "object" && "authUrl" in body) {
            return Response.json({ ...body, authUrl: "#preview-sign-in" });
          }
        }
        if (!answer.ok) {
          broken.push(`preview answered ${answer.status} to ${method} ${path}`);
        }
        return answer;
      } finally {
        active--;
      }
    },
  };
}

AbortSignal.timeout = (ms) => {
  if (probe === undefined) {
    return timeout(ms);
  }
  const timer = new AbortController();
  probe.delays.add(timer);
  return timer.signal;
};

const timers: Window = window;
timers.setTimeout = (fn: TimerHandler, ms = 0, ...args: Array<unknown>) =>
  wait(
    fn,
    (replaying || probe?.requests.length === 0) && (ms === 5000 || ms === 10_000) ? QUIET : ms,
    ...args,
  );

window.fetch = async (input, init = {}) => {
  const request = typeof input === "object" && "url" in input ? input : undefined;
  const { pathname } = new URL(request?.url ?? String(input), location.href);
  if (!pathname.startsWith("/api/")) {
    return real(input, init);
  }
  const method = init.method ?? request?.method ?? "GET";
  inFlight++;
  try {
    if (probe) {
      return await probe.handle(input, init, method, pathname.slice(4));
    }
    return await real(input, init);
  } finally {
    inFlight--;
    last = performance.now();
  }
};

const hasFadedIn = () =>
  all("[role=alert], .notice, .failed, .toast, [role=status]")
    .flatMap((notice) => notice.getAnimations())
    .every(
      ({ playState, effect }) =>
        playState !== "running" || effect?.getComputedTiming().endTime === Infinity,
    );

async function settle(shows?: string) {
  if (
    !(await until(
      () =>
        document.querySelector("main") !== null &&
        inFlight === 0 &&
        !document.querySelector(".chat .rows[data-sizing]") &&
        performance.now() - last > QUIET &&
        (!shows || all(shows).some(drawn)),
    ))
  ) {
    throw new Error(`Could not open ${shows ?? location.pathname}`);
  }
}

const ready = async (screen: Opening) => {
  await settle(screen.open === undefined ? screen.shows : undefined);
  if (screen.path === "/" && location.pathname !== "/") {
    go("/");
    await until(() => all(".row a[data-agent]").some(drawn));
    await pause(LATER);
  }
  if (screen.compose) {
    await until(() => all(".box [contenteditable]").some(drawn));
    compose();
  }
};

function reveal(target: HTMLElement) {
  if (target.closest(".under-mouse")) {
    target
      .closest(".row")
      ?.querySelector<HTMLAnchorElement>("a[data-agent]")
      ?.focus({ preventScroll: true });
  }
  const item = target.closest(".under-mouse")?.parentElement ?? target;
  const top = item.getBoundingClientRect().top;
  item.scrollIntoView({ block: "center", behavior: "instant" });
  const deltaY = top - item.getBoundingClientRect().top;
  if (deltaY) {
    item.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY }));
  }
}

async function attempt({
  screen,
  steps,
  mode,
}: {
  screen: Opening;
  steps: Array<Control>;
  mode: Mode;
}): Promise<Observation> {
  const found: Observation = { controls: [], requests: [], unknown: [], broken: [] };
  await settle(screen.shows);
  await fill();
  for (const step of steps.slice(0, -1)) {
    const at = () => candidates([]).get(step.key)?.element;
    if (!(await until(() => Boolean(at())))) {
      throw new Error(`Could not reach ${step.label}`);
    }
    const chosen = at();
    replaying = step.saved === true;
    if (chosen) {
      reveal(chosen);
      press(chosen);
    }
    await pause(replaying ? LATER : QUIET);
    if (replaying) {
      window.dispatchEvent(new Event("online"));
    }
    await settle();
    replaying = false;
    await fill();
  }
  const next = steps.at(-1);
  const before = candidates(next ? [] : found.unknown);
  if (next === undefined) {
    found.controls = [...before.values()].map(({ control }) => control);
    return found;
  }
  const target =
    before.get(next.key)?.element ??
    ((await until(() => candidates([]).has(next.key), 800))
      ? candidates([]).get(next.key)?.element
      : undefined);
  if (!target) {
    throw new Error(`Missing ${next.label}`);
  }
  reveal(target);
  const check = watch(target);
  const path = location.pathname;
  const discover = async () => {
    await fill();
    const after = candidates(found.unknown);
    found.controls = [...after.values()].flatMap(({ control }) =>
      before.has(control.key) ? [] : [control],
    );
  };
  const network = intercept(mode, next.label);
  probe = network;
  const pressedAt = performance.now();
  press(target);
  await pause(Math.max(0, RESPONSE - (performance.now() - pressedAt)));
  const heard = check.heard();
  if (check.again() && network.requests.length) {
    press(target);
  }
  await pause(LATER - RESPONSE);
  if (network.requests.length === 0) {
    if (location.pathname === path && mode === "refused") {
      await discover();
      if (
        target.matches("[type=submit]") &&
        target.isConnected &&
        drawn(target) &&
        !found.controls.length
      ) {
        found.unknown.push("submit sent no write");
      }
    }
    if (errors.length) {
      found.unknown.push(...errors);
    }
    return found;
  }
  const { requests, broken } = network;
  if (!heard) {
    broken.push(`no feedback within ${RESPONSE}ms`);
  }
  if (!(await until(check.working, QUIET))) {
    broken.push("nothing shows the write is still in progress");
  }
  const jumped = check.moved();
  if (jumped) {
    broken.push(jumped);
  }
  if (new Set(requests).size !== requests.length) {
    broken.push("a second press sent it twice");
  }
  const elsewhere = path === "/archive" ? "/scheduled" : "/archive";
  if (mode === "left") {
    go(elsewhere);
    await pause(QUIET);
  }
  if (mode === "timeout") {
    for (const timer of network.delays) {
      timer.abort(new DOMException("Timed out", "TimeoutError"));
    }
    await pause(QUIET);
    if (!network.expired()) {
      broken.push("the browser's deadline did not stop the write");
    }
  } else {
    if (mode === "saved") {
      window.dispatchEvent(new Event("online"));
      await pause(QUIET);
    }
    network.answer();
    if (!(await until(network.answered))) {
      broken.push("preview didn't answer");
    }
  }
  await pause(LATER);
  if (mode === "left") {
    if (location.pathname !== elsewhere || location.hash === "#preview-sign-in") {
      broken.push(`late answer took the reader to ${location.pathname}`);
    }
  } else if (mode === "saved") {
    const saved = check.saved();
    if (saved.pending) {
      broken.push("still pending until another read");
    }
    network.older.resolve();
    await pause(QUIET);
    if (saved.reverted()) {
      broken.push("a read begun before the save undid the change");
    }
    network.reads.resolve();
    window.dispatchEvent(new Event("online"));
    await settle();
    await pause(QUIET);
    if (saved.reverted()) {
      broken.push("the next read undid the change");
    } else if (saved.same && !saved.pending) {
      if (saved.changed()) {
        broken.push("no visible change until the next read");
      } else {
        found.unknown.push("no visible result to compare");
      }
    }
    if (location.pathname === path && !location.hash) {
      await discover();
    }
  } else {
    await until(hasFadedIn);
    const failures = check.failed(mode);
    const retry = all("[role=alert] button").find(
      (button) => button.textContent === "Try again" && drawn(button),
    );
    if (retry && (await network.retries(retry))) {
      broken.push(...failures.filter((failure) => failure !== "what was entered was lost"));
    } else {
      broken.push(...failures);
      if (retry) {
        broken.push("retry did not resubmit that choice");
      }
    }
    if (check.retryAsNew()) {
      go("/");
      await settle();
      if (!(await until(() => document.body.innerText.includes("Not sent "), 1000))) {
        broken.push("the failed task was not in the list");
      }
    }
  }
  return { ...found, requests, broken: [...broken, ...errors] };
}

Object.assign(window, { writing: { ready, try: attempt } });
