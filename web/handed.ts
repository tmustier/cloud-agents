let waiting: ReadonlyArray<File> = [];

/** Keeps files picked elsewhere on the page for the box of the next new agent, which hands over none once it has them. */
export function handOver(files: ReadonlyArray<File>): void {
  waiting = files;
}

export const handedOver = (): ReadonlyArray<File> => waiting;
