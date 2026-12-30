import { formatError } from "./parse";
import type { QueryResult } from "./session-query";

type Database = {
  copy: (owner: string) => Promise<Array<string>>;
  read: (query: string) => Promise<QueryResult>;
};

type SessionAnswer = QueryResult & { notCopied: Array<string> };

export function missingMethod(error: unknown, method: string): boolean {
  return formatError(error) === `The RPC receiver does not implement the method "${method}".`;
}

// Cloudflare can keep each busy object on an earlier release for an hour, independently of the caller.
export async function queryDuringRollout(
  owner: string,
  query: string,
  control: { querySessions: (query: string) => Promise<SessionAnswer> },
  connect: () => Database & { query: (owner: string, query: string) => Promise<SessionAnswer> },
): Promise<SessionAnswer> {
  try {
    return await control.querySessions(query);
  } catch (error) {
    if (
      !missingMethod(error, "querySessions") &&
      !missingMethod(error, "copy") &&
      !missingMethod(error, "read")
    ) {
      throw error;
    }
  }
  try {
    return await connect().query(owner, query);
  } catch (error) {
    if (!missingMethod(error, "query")) {
      throw error;
    }
  }
  const notCopied = await connect().copy(owner);
  return { ...(await connect().read(query)), notCopied };
}

/** One queue per owner, outside the Sessions object so a CPU reset loses only the in-flight SQL call. */
export class SessionQueries {
  #ready: Promise<void> = Promise.resolve();
  #copying: Promise<Array<string>> | undefined;

  run(owner: string, query: string, connect: () => Database): Promise<SessionAnswer> {
    const copied = (this.#copying ??= this.#ready
      .then(() => connect().copy(owner))
      .finally(() => {
        this.#copying = undefined;
      }));
    const answer = this.#ready.then(async () => {
      const notCopied = await copied;
      try {
        const result = await connect().read(query);
        return { ...result, notCopied };
      } catch (error) {
        if (formatError(error).includes("exceeded its CPU time limit")) {
          throw new Error(
            "The sessions query exceeded its CPU time limit. Narrow the time range or filter by exact agent_id before searching text. Join tool calls to results on both agent_id and call_id = tool_call_id; aggregate retries once instead of scanning again for every row.",
            { cause: error },
          );
        }
        if (formatError(error).includes("SQLITE_NOMEM")) {
          throw new Error(
            "The sessions query ran out of memory. A GROUP BY, ORDER BY, DISTINCT or window function holds every column it uses for each row it sorts, text included, and all the text is larger than the memory. Compute LENGTH(text) or substr(text, …) in a MATERIALIZED CTE and group or sort that, or narrow the rows first.",
            { cause: error },
          );
        }
        throw error;
      }
    });
    this.#ready = answer.then(
      () => undefined,
      () => undefined,
    );
    return answer;
  }
}
