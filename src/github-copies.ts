import { isBusy } from "./project.ts";
// agent-default (not a user rule): 2026-12-31 — memory for revalidating repeated branch and check reads in one Control.
const BUDGET = 4 * 1024 * 1024;

type Copy = { bytes: ArrayBuffer; tag: string; size: number };

/** Revalidates with GitHub for each read, and answers with the copy while GitHub is busy or unreachable. Authenticated 304s don't spend GitHub's primary request allowance.
 * https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api#use-conditional-requests-if-appropriate
 */
export class GitHubCopies {
  #login: string | undefined;
  #size = 0;
  readonly #copies = new Map<string, Copy>();

  async read(
    login: string,
    path: string,
    accept: string,
    ask: (tag?: string) => Promise<Response>,
  ): Promise<Response> {
    if (this.#login !== login) {
      this.#copies.clear();
      this.#size = 0;
      this.#login = login;
    }
    const key = JSON.stringify([path, accept]);
    const prior = this.#copies.get(key);
    const response = await ask(prior?.tag).catch((error: unknown) => {
      if (prior === undefined) {
        throw error;
      }
      return undefined;
    });
    if (response === undefined || (prior !== undefined && isBusy(response))) {
      await response?.body?.cancel();
      return new Response(prior?.bytes);
    }
    if (response.status === 304 && prior) {
      if (this.#copies.get(key) === prior) {
        this.#copies.delete(key);
        this.#copies.set(key, prior);
      }
      return new Response(prior.bytes);
    }
    const tag = response.headers.get("etag");
    if (
      response.status !== 200 ||
      !tag ||
      Number(response.headers.get("content-length")) > BUDGET
    ) {
      return response;
    }
    const bytes = await response.arrayBuffer();
    const size = bytes.byteLength + 2 * (key.length + tag.length);
    if (this.#login === login && size <= BUDGET) {
      this.#drop(key);
      for (const old of this.#copies.keys()) {
        if (this.#size + size <= BUDGET) {
          break;
        }
        this.#drop(old);
      }
      this.#copies.set(key, { bytes, tag, size });
      this.#size += size;
    }
    return new Response(bytes);
  }

  #drop(key: string) {
    this.#size -= this.#copies.get(key)?.size ?? 0;
    this.#copies.delete(key);
  }
}
