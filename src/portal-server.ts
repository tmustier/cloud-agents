import { joinSockets } from "./join-sockets";
import { formatError } from "./parse";
import { insidePort, isNavigation, localOrigin, notePage } from "./portals";
import type { Portal, PortalRow } from "./portals";

const FOLDER = "/run/portals";
// agent-default (not a user rule): 2026-12-26 — how long a server may take until it listens.
const START_SECONDS = 120;
// agent-default (not a user rule): 2026-12-26 — how much of a server's output is shown when it doesn't start.
const LOG_BYTES = 4000;

/**
 * Starts `$COMMAND` unless `$PORT` is listened on or it runs already, and waits. Prints how that went, then the end of
 * its output. Whatever the command leaves running holds its lock, which tells a server from the pid of one long gone.
 */
export const START_SERVER = String.raw`
folder=${FOLDER}/$PORT
mkdir -p "$folder"
exec 9> "$folder/start"; flock 9
listens() {
  cat /proc/net/tcp /proc/net/tcp6 2>/dev/null | awk -v port="$(printf '%04X' "$PORT")" '
    $4 == "0A" { split($2, at, ":"); if (at[2] == port) { if (at[1] ~ /^(......7F|00000000000000000000000001000000|0000000000000000FFFF0000......7F)$/) own = 1; else all = 1 } }
    END { print all ? "all" : own ? "own" : "none" }'
}
runs() { [ -e "$folder/runs" ] && ! flock -n "$folder/runs" true; }
say() { echo "$1"; tail -c ${LOG_BYTES} "$folder/log" 2>/dev/null; exit 0; }
[ "$(listens)" != all ] || say listening
if ! runs; then
  ( exec 8> "$folder/runs"; flock 8; exec setsid bash -c '
    echo $$ > "$0"; command=$COMMAND; unset COMMAND; bash -c "$command"; exit
  ' "$folder/pid" ) < /dev/null > "$folder/log" 2>&1 9>&- &
  while ! runs && [ -d "/proc/$!" ]; do sleep 0.05; done
fi
until [ "$SECONDS" -ge "$LIMIT" ]; do
  case $(listens) in
    all) say started ;;
    own) sleep 1; [ "$(listens)" = all ] && say started; say local ;;
  esac
  runs || say ended
  sleep 0.2
done
say slow
`;

// agent-default (not a user rule): 2026-12-26 — how long a server may take to end by itself.
const END_SECONDS = 5;

/**
 * Ends what the platform started for `$PORT`. Its shell goes last, to collect the others: nothing else here does, and
 * Vite won't start while the pid of its last run is in use.
 */
export const STOP_SERVER = String.raw`
folder=${FOLDER}/$PORT
[ -e "$folder/pid" ] || exit 0
shell=$(cat "$folder/pid")
runs() { [ -e "$folder/runs" ] && ! flock -n "$folder/runs" true; }
others() { pgrep -s "$shell" | grep -vx "$shell"; }
ends() { until [ "$SECONDS" -ge "$1" ]; do runs || return 0; sleep 0.1; done; return 1; }
if runs; then
  others | xargs -r kill
  ends ${END_SECONDS} || others | xargs -r kill -KILL
  ends ${END_SECONDS + 1} || kill -KILL "$shell"
fi
rm -rf "$folder"
`;

function startProblem(state: string, port: number): string | undefined {
  switch (state) {
    case "listening":
    case "started":
      return undefined;
    case "local":
      return `The server listens on localhost alone, which a portal can't reach. Have it listen on 0.0.0.0, port ${port}, for example with --host 0.0.0.0.`;
    case "ended":
      return `The command ended without listening on port ${port}.`;
    case "slow":
      return `After ${START_SECONDS} seconds nothing listens on port ${port}.`;
    default:
      return "The server could not be started.";
  }
}

type Problem = { text: string; log: string };

export type PortalLifecycleKind = "idle" | "opening" | "lazyStarting" | "failed";

type PortalLifecycle =
  | {
      readonly kind: "opening";
      token: symbol | undefined;
      readonly settled: Promise<void>;
    }
  | {
      readonly kind: "lazyStarting";
      token: symbol | undefined;
      readonly settled: Promise<void>;
    }
  | { readonly kind: "failed"; readonly problem: Problem };

type Machine = {
  /** The app's answer; undefined when the sandbox sleeps or nothing listens. */
  visit: (port: number, request: Request) => Promise<Response | undefined>;
  /** Runs bash in the agent's folder once the sandbox is ready, waking it. */
  run: (script: string, env: Record<string, string>) => Promise<string>;
  /** The same in a sandbox that is up; does nothing otherwise. */
  runIfAwake: (script: string, env: Record<string, string>) => Promise<void>;
};

/** An agent's portals: it keeps them, starts their servers and answers their visitors. */
export class Portals {
  readonly #kv: Pick<SyncKvStorage, "get" | "put">;
  readonly #machine: Machine;
  /** Where the owner opens a port. */
  readonly address: (port: number) => string;
  readonly #changed: (portals: Array<PortalRow>) => Promise<boolean>;
  readonly #publishLater: () => Promise<void>;
  /** Per-port lifecycle phase serializing `open()`, `serve()` lazy-restarts, `close()`, and start failures. */
  readonly #ports = new Map<number, PortalLifecycle>();
  readonly #used: () => Promise<void>;
  readonly #interaction: () => void;
  readonly #assets = new Map<number, Set<string>>();
  readonly #isOn: boolean;
  /** Ends what is still open to a portal once that closes. */
  readonly #open = new Map<number, AbortController>();

  constructor(options: {
    kv: Pick<SyncKvStorage, "get" | "put">;
    machine: Machine;
    address: (port: number) => string;
    /** False when the agent may have none, as it is archived. */
    changed: (portals: Array<PortalRow>) => Promise<boolean>;
    /** Has `publish` called again soon. */
    publishLater: () => Promise<void>;
    /** Without a domain nothing is listed or opened, whatever was kept. */
    isOn: boolean;
    /** Hears of every request an app answered, and of messages and the end on its sockets. */
    used: () => Promise<void>;
    interaction: () => void;
  }) {
    this.#kv = options.kv;
    this.#machine = options.machine;
    this.address = options.address;
    this.#changed = options.changed;
    this.#publishLater = options.publishLater;
    this.#used = options.used;
    this.#interaction = options.interaction;
    this.#isOn = options.isOn;
  }

  list(): Array<Portal> {
    return this.#isOn ? this.#kept() : [];
  }

  phase(port: number): PortalLifecycleKind {
    return this.#ports.get(port)?.kind ?? "idle";
  }

  #kept(): Array<Portal> {
    return this.#kv.get<Array<Portal>>("portals") ?? [];
  }

  /** Starts the server afresh and keeps the portal if that works and nobody closed it meanwhile; otherwise says why. */
  async open(portal: Portal): Promise<Problem | undefined> {
    const { port } = portal;
    const token = Symbol("opening");
    const isWanted = () => {
      const current = this.#ports.get(port);
      return current?.kind === "opening" && current.token === token;
    };
    const prior = this.#ports.get(port);
    const earlier =
      prior?.kind === "opening" || prior?.kind === "lazyStarting" ? prior.settled : undefined;
    const ended = (async () => {
      await this.#stop(port);
      await earlier;
      const problem = isWanted() ? await this.#start(portal) : undefined;
      if (!isWanted()) {
        await this.#stop(port);
        return { text: "It was closed, or opened again, before it was up.", log: "" };
      }
      if (problem === undefined) {
        this.#kv.put("portals", [...this.#kept().filter((one) => one.port !== port), portal]);
      } else {
        await this.#stop(port);
      }
      return problem;
    })();
    const settled = ended.then(
      () => {},
      () => {},
    );
    const entry: PortalLifecycle = { kind: "opening", token, settled };
    this.#ports.set(port, entry);
    try {
      const problem = await ended;
      if (problem === undefined) {
        await this.publish();
      }
      return problem;
    } finally {
      if (this.#ports.get(port) === entry) {
        this.#ports.delete(port);
      }
    }
  }

  /**
   * Closes one portal, or all of them, also those being opened, and ends their servers and connections, whether or not
   * that can be told now. Without a domain it only forgets them.
   */
  async close(port?: number): Promise<Array<Portal>> {
    const kept = this.#kept();
    const closed = kept.filter((portal) => port === undefined || portal.port === port);
    const inFlight = [...this.#ports.entries()].flatMap(([one, state]) =>
      (port === undefined || one === port) &&
      (state.kind === "opening" || state.kind === "lazyStarting")
        ? [one]
        : [],
    );
    const gone = new Set([...inFlight, ...closed.map((portal) => portal.port)]);
    if (gone.size === 0) {
      if (port === undefined) {
        this.#ports.clear();
      } else if (this.#ports.get(port)?.kind === "failed") {
        this.#ports.delete(port);
      }
      if (this.#kv.get("portals") !== undefined) {
        await this.publish();
      }
      return [];
    }
    this.#kv.put(
      "portals",
      kept.filter((portal) => !closed.includes(portal)),
    );
    for (const one of gone) {
      // What waits for the last start/opening to end still has to, so that only its token goes.
      const state = this.#ports.get(one);
      if (state?.kind === "opening" || state?.kind === "lazyStarting") {
        state.token = undefined;
      } else if (state?.kind === "failed") {
        this.#ports.delete(one);
      }
      this.#open.get(one)?.abort();
      this.#open.delete(one);
      this.#assets.delete(one);
    }
    if (this.#isOn) {
      const ended = await Promise.allSettled([...gone].map((one) => this.#stop(one)));
      for (const end of ended) {
        if (end.status === "rejected") {
          logFailure("portal_server_not_ended", end.reason);
        }
      }
    }
    await this.publish();
    return closed;
  }

  /** Has the owner's list show what is open now; tries again later if it can't, and closes all if the agent was archived. */
  async publish(): Promise<void> {
    const rows = this.#kept().map(({ port, title, path }) => ({ port, title, path }));
    let isListed: boolean;
    try {
      isListed = await this.#changed(rows);
    } catch (error) {
      logFailure("portals_not_published", error);
      await this.#publishLater();
      return;
    }
    if (!isListed && rows.length > 0) {
      await this.close();
    }
  }

  async serve(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const portal = this.list().find(({ port }) => port === insidePort(url));
    if (portal === undefined) {
      return notePage(404, CLOSED);
    }
    const { port, title } = portal;
    if (request.method === "POST" && request.headers.get(INPUT_HEADER) === "1") {
      this.#interaction();
      return new Response(null, { status: 204 });
    }
    const opens = isNavigation(request);
    const { signal } = this.#opened(port);
    const answer = await this.#machine.visit(port, new Request(localUrl(url, port), request));
    if (answer !== undefined) {
      if (opens) {
        this.#assets.set(port, new Set());
        this.#interaction();
      } else if (
        request.method === "GET" &&
        ASSETS.has(request.headers.get("sec-fetch-dest") ?? "")
      ) {
        const seen = this.#assets.get(port);
        if (seen && !seen.has(url.pathname) && seen.size < MAX_ASSETS) {
          seen.add(url.pathname);
          this.#interaction();
        }
      }
      await this.#used();
      const page =
        opens &&
        answer.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() === "text/html" &&
        answer.body !== null
          ? withInput(answer)
          : answer;
      return untilClosed(page, signal, () => {
        this.#used().catch((error: unknown) => logFailure("portal_save_not_planned", error));
      });
    }
    // A forgotten tab asks for things by itself, which must not keep waking the sandbox.
    if (!opens) {
      return new Response("The app isn't running. Reload the page to start it.", { status: 503 });
    }
    const state = this.#ports.get(port);
    if (state?.kind === "failed") {
      this.#ports.delete(port);
      return notePage(500, `${state.problem.text} Reload to try again.`, {
        log: state.problem.log,
      });
    }
    if (state === undefined) {
      const token = Symbol("lazyStarting");
      const { promise: settled, resolve: done } = Promise.withResolvers<void>();
      const entry: PortalLifecycle = { kind: "lazyStarting", token, settled };
      this.#ports.set(port, entry);
      void this.#start(portal)
        .then(async (failed) => {
          if (this.#ports.get(port) !== entry) {
            return;
          }
          if (entry.token === undefined || !this.list().some((one) => one.port === port)) {
            this.#ports.delete(port);
            await this.#stop(port);
          } else if (failed !== undefined) {
            this.#ports.set(port, { kind: "failed", problem: failed });
          } else {
            this.#ports.delete(port);
          }
        })
        .catch((error: unknown) => {
          if (this.#ports.get(port) === entry) {
            this.#ports.delete(port);
          }
          logFailure("portal_server_not_ended", error);
        })
        .finally(done);
    }
    return notePage(503, `Starting ${title}…`, { again: true });
  }

  #opened(port: number): AbortController {
    const opened = this.#open.get(port) ?? new AbortController();
    this.#open.set(port, opened);
    return opened;
  }

  async #start({ port, command }: Portal): Promise<Problem | undefined> {
    try {
      const said = await this.#machine.run(START_SERVER, {
        PORT: String(port),
        PUBLIC_URL: this.address(port),
        COMMAND: command,
        LIMIT: String(START_SECONDS),
      });
      const end = said.indexOf("\n");
      const text = startProblem(end === -1 ? said : said.slice(0, end), port);
      return text === undefined ? undefined : { text, log: said.slice(end + 1).trim() };
    } catch (error) {
      return { text: formatError(error), log: "" };
    }
  }

  async #stop(port: number): Promise<void> {
    await this.#machine.runIfAwake(STOP_SERVER, { PORT: String(port) });
  }
}

function logFailure(event: string, error: unknown): void {
  // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
  console.log(JSON.stringify({ event, error: formatError(error) }));
}

const CLOSED = "This portal is closed.";
const ASSETS = new Set(["image", "style", "script", "font", "audio", "video"]);
// agent-default (not a user rule): 2026-12-30 — bound per-page memory even for an app that generates new asset paths forever.
const MAX_ASSETS = 1024;
const INPUT_HEADER = "x-cloud-agents-portal-input";
// agent-default (not a user rule): 2026-12-30 — coalesce a burst of input without a timer in an idle page.
const INPUT_INTERVAL_MS = 10_000;

/** Socket frames and fetches can be automatic. A page reports trusted input without sending what was typed. */
function withInput(answer: Response): Response {
  const script = `<script>(()=>{
    let next = 0;
    const input = event => {
      if (!event.isTrusted || Date.now() < next) return;
      next = Date.now() + ${INPUT_INTERVAL_MS};
      fetch(location.origin + "/", {method:"POST",headers:{"${INPUT_HEADER}":"1"},keepalive:true}).catch(()=>{});
    };
    for (const type of ["pointerdown", "keydown", "input", "wheel", "touchstart"]) {
      addEventListener(type, input, {capture:true, passive:true});
    }
  })()</script>`;
  let added = false;
  return new HTMLRewriter()
    .on("head, body", {
      element: (element) => {
        if (!added) {
          element.append(script, { html: true });
          added = true;
        }
      },
    })
    .transform(answer);
}

/** `answer`, whose socket or endless body ends when `signal` says that the portal closed. */
export function untilClosed(answer: Response, signal: AbortSignal, used: () => void): Response {
  if (signal.aborted) {
    answer.webSocket?.accept();
    answer.webSocket?.close(1001, CLOSED);
    void answer.body?.cancel();
    return notePage(404, CLOSED);
  }
  if (answer.webSocket) {
    const { 0: client, 1: server } = new WebSocketPair();
    const app = answer.webSocket;
    const end = () => {
      server.close(1001, CLOSED);
      app.close(1001, CLOSED);
    };
    signal.addEventListener("abort", end);
    server.addEventListener("message", used);
    void joinSockets(server, app).then(() => {
      signal.removeEventListener("abort", end);
      used();
    });
    // The rest of the app's handshake is about its own connection.
    const protocol = answer.headers.get("sec-websocket-protocol");
    return new Response(null, {
      status: 101,
      webSocket: client,
      headers: protocol === null ? {} : { "sec-websocket-protocol": protocol },
    });
  }
  return answer.body === null || answer.headers.has("content-length")
    ? answer
    : new Response(answer.body.pipeThrough(new TransformStream(), { signal }), answer);
}

function localUrl(url: URL, port: number): URL {
  const local = new URL(localOrigin(port));
  local.pathname = url.pathname;
  local.search = url.search;
  return local;
}
