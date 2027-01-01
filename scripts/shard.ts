export type Shard = { part: number; parts: number };

/** The part of a suite that this machine runs, from `SHARD`, such as `2/4`. All of it without one. */
export function shard(of = process.env["SHARD"]): Shard {
  if (!of) {
    return { part: 1, parts: 1 };
  }
  const [, part = 0, parts = 0] = (/^(\d+)\/(\d+)$/.exec(of) ?? []).map(Number);
  if (part < 1 || part > parts) {
    throw new Error(`SHARD is ${of}; it has to be such as 2/4.`);
  }
  return { part, parts };
}

/** Every so many of `all`, so that neighbours, which take about as long, go to different machines. */
export function ours<Item>(
  all: ReadonlyArray<Item>,
  { part, parts }: Shard = shard(),
): Array<Item> {
  return all.filter((_, at) => at % parts === part - 1);
}
