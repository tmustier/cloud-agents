import type { AppEvent } from "./app-events.ts";
import { pageAt } from "./page-route.ts";

export type UseWindow = { from: number; to: number; control?: string; most?: number };
export type VisitEvents = { visit: string; device: string; events: ReadonlyArray<AppEvent> };

// agent-default (not a user rule): 2027-01-01 — a longer pause between two events is a look away, not use.
const IDLE_MS = 60_000;
// agent-default (not a user rule): 2027-01-01 — a screen left sooner was passed through or opened in vain.
const GLANCE_MS = 4000;
// agent-default (not a user rule): 2027-01-01 — what takes effect this soon after a press is that press's doing.
const CAUSED_MS = 1500;
// agent-default (not a user rule): 2027-01-01 — what was held for its undo is sent this close to when that ends.
const SENT_MS = 700;
// agent-default (not a user rule): 2027-01-01 — the same control this often in this time is pressed in vain.
const AGAIN_TIMES = 3;
const AGAIN_MS = 2000;
// agent-default (not a user rule): 2027-01-01 — a swipe goes sideways when it is this far and mostly so; others scroll.
const SIDEWAYS_PX = 40;
// agent-default (not a user rule): 2027-01-01
const DEFAULT_MOST = 12;

/** The screen at an address, with what is open beside a chat, such as `chat/changes`. */
export function screenOf(path: string): string {
  const page = pageAt(path);
  if (page === undefined) {
    return "elsewhere";
  }
  const inside =
    page.view ??
    (page.portal === undefined ? undefined : "portal") ??
    (page.file === undefined ? undefined : "file") ??
    page.settingsPart;
  return page.screen === "models" || inside === undefined
    ? page.screen
    : `${page.screen}/${inside}`;
}

type Job = { ms: Array<number>; presses: Array<number>; scrolls: Array<number>; routes: Tally };
type Step = { at: number; name: string; control: string; screen: string };

/** Counts by name. */
class Tally {
  readonly #counts = new Map<string, number>();
  get total(): number {
    return [...this.#counts.values()].reduce((sum, one) => sum + one, 0);
  }
  add(name: string, by = 1): void {
    this.#counts.set(name, (this.#counts.get(name) ?? 0) + by);
  }
  of(name: string): number {
    return this.#counts.get(name) ?? 0;
  }
  top(most = Number.POSITIVE_INFINITY): Array<[string, number]> {
    return [...this.#counts].toSorted((a, b) => b[1] - a[1]).slice(0, most);
  }
}

const share = (values: ReadonlyArray<number>, part: number): number =>
  values.toSorted((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * part))] ??
  0;
const median = (values: ReadonlyArray<number>) => share(values, 0.5);
const seconds = (ms: number) => `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s`;
const percent = (part: number, whole: number) =>
  whole === 0 ? "0%" : `${Math.round((100 * part) / whole)}%`;
const day = (at: number) => new Date(at).toISOString().slice(0, 16).replace("T", " ");
const line = (name: string, ...facts: ReadonlyArray<string | undefined>) =>
  `- ${name}: ${facts.filter((fact) => fact !== undefined).join(", ")}`;
const list = (title: string, lines: ReadonlyArray<string>) =>
  lines.length === 0 ? [] : [`## ${title}\n${lines.join("\n")}`];
const numberOf = (value: unknown) => (typeof value === "number" ? value : 0);
const wordOf = (value: unknown) => (typeof value === "string" ? value : undefined);

function into<T>(map: Map<string, T>, key: string, make: () => T): T {
  const had = map.get(key);
  if (had !== undefined) {
    return had;
  }
  const made = make();
  map.set(key, made);
  return made;
}

/**
 * How one person uses the page, from what its recorder kept (`web/recorder.ts`): where their time goes, the ways they
 * take, what each thing they get done costs them, and where presses lead nowhere.
 */
export class PageUse {
  readonly #window: UseWindow;
  readonly #active = new Map<string, number>();
  readonly #devices = new Tally();
  readonly #stays = new Map<string, Array<number>>();
  readonly #scrolls = new Tally();
  readonly #moves = new Map<string, { by: Tally; after: Array<number> }>();
  readonly #hops = new Tally();
  readonly #presses = new Tally();
  readonly #dead = new Tally();
  readonly #again = new Tally();
  readonly #tookBack = new Tally();
  readonly #sideways = new Tally();
  readonly #runs = new Tally();
  readonly #jobs = new Map<string, Job>();
  readonly #outcomes = new Tally();
  readonly #arrivals = new Map<string, Array<number>>();
  readonly #wrong = new Tally();
  readonly #before = new Tally();
  readonly #after = new Tally();
  #stretches: Array<number> = [];

  constructor(window: UseWindow) {
    this.#window = window;
  }

  /** Takes in all of one visit, in any order. */
  addVisit({ device, events }: Omit<VisitEvents, "visit">): void {
    const { from, to } = this.#window;
    const inOrder = events
      .filter(([at]) => at >= from && at < to)
      .toSorted(([one], [other]) => one - other);
    let screen: string | undefined;
    let arrivedAt: number | undefined;
    let cameFrom: string | undefined;
    let shownAt: number | undefined;
    let lastAt: number | undefined;
    let steps: Array<Step> = [];
    let job = { at: 0, presses: 0, scrolls: 0, route: new Array<string>() };
    let used: Step | undefined;
    const due: Array<number> = [];

    const begin = (at: number) => {
      job = { at, presses: 0, scrolls: 0, route: screen === undefined ? [] : [screen] };
    };
    const shown = (at: number) => {
      shownAt = at;
      lastAt = at;
      arrivedAt = undefined;
      cameFrom = undefined;
      steps = [];
      used = undefined;
      begin(at);
    };
    const pass = (at: number) => {
      if (lastAt !== undefined && shownAt !== undefined && screen !== undefined) {
        const gap = at - lastAt;
        if (gap < IDLE_MS) {
          this.#active.set(screen, (this.#active.get(screen) ?? 0) + gap);
          this.#devices.add(device, gap);
        }
      }
      lastAt = at;
    };
    const press = (at: number, name: string, control: string, isDead: boolean) => {
      const where = screen ?? "elsewhere";
      const step: Step = { at, name, control, screen: where };
      const before = steps.at(-1);
      this.#presses.add(`${name} @ ${where}`);
      if (isDead) {
        this.#dead.add(`${name} @ ${where}`);
      }
      job.presses += 1;
      steps = [...steps.slice(-7), step];
      const alike = steps.filter((one) => one.name === name && at - one.at < AGAIN_MS);
      if (alike.length === AGAIN_TIMES) {
        this.#again.add(`${name} @ ${where}`);
      }
      const run = steps.slice(-3);
      if (run.length === 3) {
        this.#runs.add(run.map((one) => one.name).join(" → "));
      }
      const { control: wanted } = this.#window;
      if (wanted !== undefined) {
        if (control.includes(wanted)) {
          this.#before.add(before === undefined ? "(first thing)" : before.name);
        }
        if (before?.control.includes(wanted) === true) {
          this.#after.add(name);
        }
      }
    };
    /** Something took effect at `at`, by the last press when that was just now. */
    const finish = (at: number, what: string) => {
      const last = steps.at(-1);
      if (last === undefined || last === used || at - last.at > CAUSED_MS) {
        return;
      }
      used = last;
      const one = into(this.#jobs, `${last.name} ⇒ ${what}`, () => ({
        ms: [],
        presses: [],
        scrolls: [],
        routes: new Tally(),
      }));
      one.ms.push(at - job.at);
      one.presses.push(job.presses);
      one.scrolls.push(job.scrolls);
      one.routes.add(job.route.join(" → "));
      begin(at);
    };

    for (const [at, kind, path, details = {}] of inOrder) {
      if (screen === undefined) {
        screen = screenOf(path);
        begin(at);
      }
      if (kind === "opened" || kind === "brought back") {
        screen = screenOf(path);
        shown(at);
        continue;
      }
      pass(at);
      const control = wordOf(details["control"]);
      const name = control ?? wordOf(details["on"])?.split(" > ").at(-1) ?? "?";
      switch (kind) {
        case "put away":
          if (shownAt !== undefined) {
            this.#stretches.push(at - shownAt);
          }
          shownAt = undefined;
          break;
        case "went": {
          const left = screenOf(wordOf(details["from"]) ?? path);
          const to = screenOf(path);
          const move = into(this.#moves, `${left} → ${to}`, () => ({ by: new Tally(), after: [] }));
          move.by.add(wordOf(details["by"]) ?? "?");
          if (arrivedAt !== undefined) {
            const stay = at - arrivedAt;
            move.after.push(stay);
            into(this.#stays, left, () => []).push(stay);
            if (stay < GLANCE_MS && cameFrom !== undefined) {
              this.#hops.add(`${cameFrom} → ${left} → ${to}`);
            }
          }
          cameFrom = left;
          arrivedAt = at;
          screen = to;
          if (job.route.at(-1) !== to) {
            job.route.push(to);
          }
          break;
        }
        case "arrived":
          into(this.#arrivals, screenOf(path), () => []).push(numberOf(details["ms"]));
          break;
        case "tapped":
        case "clicked":
          press(at, name, control ?? "", details["isUnheard"] === true && control !== undefined);
          break;
        case "held":
          press(at, `hold ${name}`, control ?? "", false);
          break;
        case "key":
          press(at, `key ${wordOf(details["command"]) ?? "?"}`, "", false);
          break;
        case "swiped": {
          const [x, y] = Array.isArray(details["by"]) ? details["by"].map(numberOf) : [];
          if (x !== undefined && y !== undefined) {
            if (Math.abs(x) > SIDEWAYS_PX && Math.abs(x) > 2 * Math.abs(y)) {
              const way = x > 0 ? "swipe right" : "swipe left";
              this.#sideways.add(`${way} on ${name} @ ${screen}`);
              press(at, way, control ?? "", false);
            } else if (Math.abs(y) > Math.abs(x)) {
              job.scrolls += 1;
              this.#scrolls.add(screen);
            }
          }
          break;
        }
        case "decided":
          due.push(at + numberOf(details["ms"]));
          finish(at, "can be undone first");
          break;
        case "took back":
          this.#tookBack.add(steps.at(-1)?.name ?? "?");
          due.pop();
          break;
        case "did": {
          const what = wordOf(details["what"]) ?? "?";
          this.#outcomes.add(what);
          const waited = due.findIndex((one) => Math.abs(one - at) < SENT_MS);
          if (waited === -1) {
            finish(at, what);
          } else {
            due.splice(waited, 1);
          }
          break;
        }
        case "odd":
          this.#wrong.add(wordOf(details["what"]) ?? "odd");
          break;
        case "refused":
        case "unreachable":
        case "error":
        case "unhandled":
        case "page broke":
          this.#wrong.add(kind);
          break;
        default:
      }
    }
  }

  /** What was found, as Markdown, each list with its most frequent first. */
  text(): string {
    const { from, to, control, most = DEFAULT_MOST } = this.#window;
    const all = [...this.#active.values()].reduce((sum, ms) => sum + ms, 0);
    const counted = (tally: Tally) =>
      tally.top(most).map(([name, times]) => line(name, `${times}×`));
    if (all === 0) {
      return `Nothing recorded of the page between ${day(from)} and ${day(to)} UTC.`;
    }
    const screens = [...this.#active]
      .toSorted((a, b) => b[1] - a[1])
      .slice(0, most)
      .map(([name, ms]) => {
        const stays = this.#stays.get(name) ?? [];
        const glances = stays.filter((stay) => stay < GLANCE_MS).length;
        const arrivals = this.#arrivals.get(name) ?? [];
        return line(
          name,
          `${Math.round(ms / 60_000)} min (${percent(ms, all)})`,
          stays.length === 0
            ? undefined
            : `left ${stays.length}×, after ${seconds(median(stays))} at the median and within ${GLANCE_MS / 1000} s ${percent(glances, stays.length)} of the time`,
          `${this.#scrolls.of(name)} scrolls`,
          arrivals.length === 0
            ? undefined
            : `drawn in ${seconds(median(arrivals))}, slowest tenth ${seconds(share(arrivals, 0.9))}`,
        );
      });
    const moves = [...this.#moves]
      .toSorted((a, b) => b[1].by.total - a[1].by.total)
      .slice(0, most)
      .map(([name, { by, after }]) =>
        line(
          name,
          `${by.total}× (${by
            .top()
            .map(([how, times]) => `${how} ${times}`)
            .join(", ")})`,
          after.length === 0 ? undefined : `after ${seconds(median(after))}`,
        ),
      );
    const jobs = [...this.#jobs]
      .toSorted((a, b) => b[1].ms.length - a[1].ms.length)
      .slice(0, most)
      .map(([name, { ms, presses, scrolls, routes }]) => {
        const [[route, times] = ["", 0]] = routes.top(1);
        return line(
          name,
          `${ms.length}×`,
          `${seconds(median(ms))}, ${median(presses)} presses and ${median(scrolls)} scrolls at the median`,
          `mostly ${route} (${percent(times, ms.length)})`,
        );
      });
    return [
      `# Use of the page, ${day(from)} to ${day(to)} UTC\n${Math.round(all / 60_000)} minutes in use, in ${this.#stretches.length} stretches of ${seconds(median(this.#stretches))} at the median. ${this.#presses.total} presses. Devices: ${this.#devices
        .top()
        .map(([name, ms]) => `${name} ${percent(ms, all)}`)
        .join(", ")}.`,
      ...(control === undefined
        ? []
        : [
            ...list(`Just before ${control}`, counted(this.#before)),
            ...list(`Just after ${control}`, counted(this.#after)),
          ]),
      ...list("Screens", screens),
      ...list("Ways between screens", moves),
      ...list(`Passed through within ${GLANCE_MS / 1000} s`, counted(this.#hops)),
      ...list(
        "What got done, and what it took since the thing before it or since the page came up",
        jobs,
      ),
      ...list("What took effect, whatever led to it", counted(this.#outcomes)),
      ...list("Pressed most", counted(this.#presses)),
      ...list("Three presses in a row", counted(this.#runs)),
      ...list("Swiped sideways", counted(this.#sideways)),
      ...list("Pressed without effect", counted(this.#dead)),
      ...list(
        `Pressed ${AGAIN_TIMES} times or more within ${AGAIN_MS / 1000} s`,
        counted(this.#again),
      ),
      ...list("Taken back", counted(this.#tookBack)),
      ...list("Went wrong", counted(this.#wrong)),
    ].join("\n\n");
  }
}
