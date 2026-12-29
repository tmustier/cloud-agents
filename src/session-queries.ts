import { formatError } from "./parse";
import type { QueryResult } from "./session-query";

type Database = {
  copy: (owner: string) => Promise<Array<string>>;
  read: (query: string) => Promise<QueryResult>;
};

/** One queue per owner, outside the Sessions object so a CPU reset loses only the in-flight SQL call. */
export class SessionQueries {
  #ready: Promise<void> = Promise.resolve();
  #copying: Promise<Array<string>> | undefined;

  run(
    owner: string,
    query: string,
    connect: () => Database,
  ): Promise<QueryResult & { notCopied: Array<string> }> {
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
