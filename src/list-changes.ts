type Change = {
  id: string;
  revision: number;
  newer: Change | undefined;
  older: Change | undefined;
};

/** Newest change per agent, newest first. A read costs the number of changed agents, whatever the age of the cursor. */
export class ListChanges {
  readonly #epoch = `${crypto.randomUUID()}:`;
  readonly #byId = new Map<string, Change>();
  #latest: Change | undefined;
  #revision = 0;

  change(id: string): void {
    const old = this.#byId.get(id);
    if (old !== undefined) {
      if (old.newer === undefined) {
        old.revision = ++this.#revision;
        return;
      }
      old.newer.older = old.older;
      if (old.older !== undefined) {
        old.older.newer = old.newer;
      }
    }
    const item = { id, revision: ++this.#revision, newer: undefined, older: this.#latest };
    if (this.#latest !== undefined) {
      this.#latest.newer = item;
    }
    this.#latest = item;
    this.#byId.set(id, item);
  }

  /** No `ids` means take a fresh snapshot, including after a restart or a move to a different owner. */
  since(cursor?: string): { cursor: string; ids?: Array<string> } {
    const current = this.#epoch + this.#revision;
    const revision = Number(cursor?.slice(this.#epoch.length));
    if (
      !Number.isSafeInteger(revision) ||
      revision < 0 ||
      revision > this.#revision ||
      cursor !== this.#epoch + revision
    ) {
      return { cursor: current };
    }
    const ids = [];
    for (
      let next = this.#latest;
      next !== undefined && next.revision > revision;
      next = next.older
    ) {
      ids.push(next.id);
    }
    return { cursor: current, ids };
  }
}
