/** A projection of the root transcript, valid until an entry is appended or its harness closes. */
export class EntryView<T> {
  readonly #read: () => Promise<T>;
  #current: Promise<T> | undefined;

  constructor(read: () => Promise<T>) {
    this.#read = read;
  }

  clear(): void {
    this.#current = undefined;
  }

  get(): Promise<T> {
    if (this.#current === undefined) {
      const reading = this.#read().catch((error: unknown) => {
        if (this.#current === reading) {
          this.clear();
        }
        throw error;
      });
      this.#current = reading;
    }
    return this.#current;
  }
}
