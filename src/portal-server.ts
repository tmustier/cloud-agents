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
runs() { ! flock -n "$folder/runs" true; }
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
runs() { ! flock -n "$folder/runs" true; }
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
  readonly #changed: (portals: Array<PortalRow>) => Promise<void>;
  readonly #publishLater: () => Promise<void>;
  readonly #starting = new Set<number>();
  readonly #problems = new Map<number, Problem>();
  readonly #used: () => Promise<void>;
  readonly #isOn: boolean;
  /** Ends what is still open to a portal once that closes. */
  readonly #open = new Map<number, AbortController>();

  constructor(options: {
    kv: Pick<SyncKvStorage, "get" | "put">;
    machine: Machine;
    address: (port: number) => string;
    changed: (portals: Array<PortalRow>) => Promise<void>;
    /** Has `publish` called again soon. */
    publishLater: () => Promise<void>;
    /** Without a domain nothing is listed or opened, whatever was kept. */
    isOn: boolean;
    /** Hears of every request an app answered, and of messages and the end on its sockets. */
    used: () => Promise<void>;
  }) {
    this.#kv = options.kv;
    this.#machine = options.machine;
    this.address = options.address;
    this.#changed = options.changed;
    this.#publishLater = options.publishLater;
    this.#used = options.used;
    this.#isOn = options.isOn;
  }

  list(): Array<Portal> {
    return this.#isOn ? this.#kept() : [];
  }

  #kept(): Array<Portal> {
    return this.#kv.get<Array<Portal>>("portals") ?? [];
  }

  /** Starts the server afresh and keeps the portal if that works; otherwise what went wrong. */
  async open(portal: Portal): Promise<Problem | undefined> {
    await this.#stop(portal.port);
    const problem = await this.#start(portal);
    if (problem !== undefined) {
      await this.#stop(portal.port);
      return problem;
    }
    this.#kv.put("portals", [...this.#kept().filter(({ port }) => port !== portal.port), portal]);
    await this.publish();
    return undefined;
  }

  /**
   * Closes one portal, or all of them, and ends their servers and connections, whether or not that can be told now.
   * Without a domain it only forgets them.
   */
  async close(port?: number): Promise<Array<Portal>> {
    const kept = this.#kept();
    const closed = kept.filter((portal) => port === undefined || portal.port === port);
    if (closed.length === 0) {
      return [];
    }
    this.#kv.put(
      "portals",
      kept.filter((portal) => !closed.includes(portal)),
    );
    for (const { port: gone } of closed) {
      this.#open.get(gone)?.abort();
      this.#open.delete(gone);
      this.#problems.delete(gone);
    }
    if (this.#isOn) {
      const ended = await Promise.allSettled(closed.map(({ port: gone }) => this.#stop(gone)));
      for (const end of ended) {
        if (end.status === "rejected") {
          logFailure("portal_server_not_ended", end.reason);
        }
      }
    }
    await this.publish();
    return closed;
  }

  /** Has the owner's list show what is open now; tries again later if it can't. */
  async publish(): Promise<void> {
    const rows = this.#kept().map(({ port, title, path }) => ({ port, title, path }));
    try {
      await this.#changed(rows);
    } catch (error) {
      logFailure("portals_not_published", error);
      await this.#publishLater();
    }
  }

  async serve(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const portal = this.list().find(({ port }) => port === insidePort(url));
    if (portal === undefined) {
      return notePage(404, CLOSED);
    }
    const { port, title } = portal;
    const opens = isNavigation(request);
    const { signal } = this.#opened(port);
    const answer = await this.#machine.visit(port, new Request(localUrl(url, port), request));
    if (answer !== undefined) {
      await this.#used();
      return untilClosed(answer, signal, () => {
        this.#used().catch((error: unknown) => logFailure("portal_save_not_planned", error));
      });
    }
    // A forgotten tab asks for things by itself, which must not keep waking the sandbox.
    if (!opens) {
      return new Response("The app isn't running. Reload the page to start it.", { status: 503 });
    }
    const problem = this.#problems.get(port);
    if (problem !== undefined) {
      this.#problems.delete(port);
      return notePage(500, `${problem.text} Reload to try again.`, { log: problem.log });
    }
    if (!this.#starting.has(port)) {
      this.#starting.add(port);
      void this.#start(portal)
        .then((failed) => {
          if (failed !== undefined) {
            this.#problems.set(port, failed);
          }
        })
        .finally(() => this.#starting.delete(port));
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
