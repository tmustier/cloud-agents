import type { WebSocketLike } from "@earendil-works/pi-roam/v1";
import type { SessionConnection } from "./session-host";

export type PiConnectionState =
  | { readonly kind: "idle" }
  | {
      readonly kind: "opening";
      readonly generation: number;
      readonly settled: Promise<SessionConnection | undefined>;
    }
  | {
      readonly kind: "open";
      readonly generation: number;
      readonly connection: SessionConnection;
    }
  | {
      readonly kind: "closing";
      readonly generation: number;
      readonly done: Promise<void>;
    };

/** One host per agent, including while the previous host is starting or closing. */
export class PiConnections {
  #state: PiConnectionState = { kind: "idle" };
  #generation = 0;

  get state(): PiConnectionState["kind"] {
    return this.#state.kind;
  }

  async replace(
    socket: WebSocketLike,
    open: () => Promise<SessionConnection>,
    waitUntil: (work: Promise<void>) => void,
  ): Promise<void> {
    const generation = ++this.#generation;
    const prev = this.#state;
    const opening = (async () => {
      if (prev.kind === "closing") {
        await prev.done;
      } else if (prev.kind === "open") {
        await prev.connection.close();
      } else if (prev.kind === "opening") {
        const previous = await prev.settled;
        await previous?.close();
      }
      const connection = await open();
      if (this.#state.kind === "opening" && this.#state.generation === generation) {
        this.#state = { kind: "open", generation, connection };
      }
      return connection;
    })();
    const settled = opening.catch(() => {
      if (this.#state.kind === "opening" && this.#state.generation === generation) {
        this.#state = { kind: "idle" };
      }
      return undefined;
    });
    this.#state = { kind: "opening", generation, settled };
    const end = () => {
      const current = this.#state;
      if (
        (current.kind === "opening" || current.kind === "open") &&
        current.generation === generation
      ) {
        const closing =
          current.kind === "open"
            ? current.connection.close()
            : current.settled.then((connection) => connection?.close());
        const done = closing
          .then(
            () => undefined,
            () => undefined,
          )
          .then(() => {
            if (this.#state.kind === "closing" && this.#state.generation === generation) {
              this.#state = { kind: "idle" };
            }
          });
        this.#state = { kind: "closing", generation, done };
        waitUntil(done);
      }
    };
    socket.addEventListener("close", end);
    socket.addEventListener("error", end);
    await opening;
  }
}
