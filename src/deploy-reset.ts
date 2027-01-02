import { formatError } from "./parse";

/**
 * Asks a Durable Object again when a deploy reset it before it answered. `read` makes its own stub, as one that saw the
 * reset stays broken. Only for what may be asked twice: the error doesn't say whether a write was kept.
 */
export async function readThroughDeploy<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (error) {
    if (formatError(error) !== "Durable Object reset because its code was updated.") {
      throw error;
    }
    return read();
  }
}
