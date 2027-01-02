import { formatError } from "./parse";

// A Durable Object stub that saw a reset stays broken, so `read` makes its own. The error doesn't say whether a write
// was kept, so this is only for what may be asked twice.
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
