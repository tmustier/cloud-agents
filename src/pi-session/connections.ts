import type { WebSocketLike } from "@earendil-works/pi-roam/v1";
import type { SessionConnection } from "./session-host";

/** One host per agent, including while the previous host is starting or closing. */
export class PiConnections {
  #current: Promise<SessionConnection | undefined> = Promise.resolve(undefined);

  async replace(
    socket: WebSocketLike,
    open: () => Promise<SessionConnection>,
    waitUntil: (work: Promise<void>) => void,
  ): Promise<void> {
    const opening = this.#current.then(async (previous) => {
      await previous?.close();
      return open();
    });
    const current = opening.catch(() => undefined);
    this.#current = current;
    const end = () => {
      if (this.#current === current) {
        const closing = current.then((connection) => connection?.close());
        this.#current = closing.then(
          () => undefined,
          () => undefined,
        );
        waitUntil(closing);
      }
    };
    socket.addEventListener("close", end);
    socket.addEventListener("error", end);
    await opening;
  }
}
