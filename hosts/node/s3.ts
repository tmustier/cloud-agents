import { AwsClient } from "aws4fetch";
import type { BlobMeta, BlobStore, Log } from "./ports.ts";

/** Any store that speaks S3 and keeps the first of two writes that both ask for nothing to be there. */
export function s3(of: { url: string; key: string; secret: string; region?: string }): { log: Log; blobs: BlobStore } {
  const client = new AwsClient({ accessKeyId: of.key, secretAccessKey: of.secret, service: "s3", region: of.region ?? "auto", retries: 2 });
  const plainFetch = globalThis.fetch;
  const ask = async (method: string, key: string, init: { headers?: Record<string, string>; body?: BodyInit } = {}, fine: Array<number> = []) => {
    const url = key.startsWith("?") ? of.url + key : `${of.url}/${key.split("/").map(encodeURIComponent).join("/")}`;
    const answer = await plainFetch(await client.sign(url, { method, ...init }));
    if (!answer.ok && !fine.includes(answer.status)) {
      throw new Error(`${method} ${key} answered ${answer.status}: ${(await answer.text()).slice(0, 300)}`);
    }
    return answer;
  };
  const list = async (prefix: string): Promise<Array<string>> => {
    const keys: Array<string> = [];
    for (let more: string | undefined = ""; more !== undefined; ) {
      const query = new URLSearchParams({ "list-type": "2", "encoding-type": "url", prefix, ...(more && { "continuation-token": more }) });
      const xml = await (await ask("GET", `?${query}`)).text();
      keys.push(...[...xml.matchAll(/<Key>([^<]*)<\/Key>/g)].map(([, key = ""]) => decodeURIComponent(key.replaceAll("+", " "))));
      more = /<NextContinuationToken>([^<]*)</.exec(xml)?.[1]?.replaceAll("&amp;", "&");
    }
    return keys;
  };
  const drop = async (keys: ReadonlyArray<string>) => void (await Promise.all(keys.map((key) => ask("DELETE", key, {}, [404]))));
  const found = async (key: string) => {
    const answer = await ask("GET", key, {}, [404]);
    return answer.ok ? new Uint8Array(await answer.arrayBuffer()) : undefined;
  };
  const numbered = (at: number) => String(at).padStart(12, "0");
  const numberOf = (key: string) => Number(key.slice(key.lastIndexOf("/") + 1));

  const log: Log = {
    append: async (name, at, entry) =>
      (await ask("PUT", `log/${name}/e/${numbered(at)}`, { headers: { "if-none-match": "*" }, body: entry as never }, [409, 412])).ok,
    read: async (name, seen = 0) => {
      for (;;) {
        // The entries first: a rebase writes its base before it drops entries, so the newest base found afterwards has
        // every entry after it still in this list. The other way round, an older base could meet a list with a gap.
        const entries = await list(`log/${name}/e/`);
        const newest = (await list(`log/${name}/b/`)).toSorted().findLast((key) => numberOf(key) > seen);
        const from = newest === undefined ? seen : numberOf(newest);
        const [base, ...after] = await Promise.all([
          newest === undefined ? undefined : found(newest),
          ...entries.toSorted().filter((key) => numberOf(key) > from).map(async (key) => ({ at: numberOf(key), entry: await found(key) })),
        ]);
        // What is gone since it was listed went with a newer base, which the next look finds.
        if (after.every(({ entry }) => entry !== undefined) && (newest === undefined || base !== undefined)) {
          return {
            ...(base !== undefined && { base: { at: from, bytes: base } }),
            entries: after as Array<{ at: number; entry: Uint8Array }>,
          };
        }
      }
    },
    rebase: async (name, at, whole) => {
      await ask("PUT", `log/${name}/b/${numbered(at)}`, { body: whole as never });
      await drop([
        ...(await list(`log/${name}/e/`)).filter((key) => numberOf(key) <= at),
        ...(await list(`log/${name}/b/`)).filter((key) => numberOf(key) < at),
      ]);
    },
  };

  const META = "x-amz-meta-about";
  const about = (answer: Response): BlobMeta => {
    const { http = {}, custom = {} } = JSON.parse(decodeURIComponent(answer.headers.get(META) ?? "%7B%7D"));
    return {
      size: Number(answer.headers.get("content-length")),
      etag: (answer.headers.get("etag") ?? "").replaceAll('"', ""),
      uploaded: Date.parse(answer.headers.get("last-modified") ?? "") || 0,
      http,
      custom,
    };
  };
  // Keys go under a prefix of their own, and encoded, as some stores keep them as paths.
  const place = (key: string) => `blobs/${encodeURIComponent(key)}`;
  const blobs: BlobStore = {
    head: async (key) => {
      const answer = await ask("HEAD", place(key), {}, [404]);
      return answer.ok ? about(answer) : undefined;
    },
    read: (key, range) =>
      ReadableStream.from(
        (async function* () {
          if (range?.length !== 0) {
            const headers = range && { range: `bytes=${range.offset}-${range.offset + range.length - 1}` };
            yield* (await ask("GET", place(key), headers && { headers })).body ?? [];
          }
        })(),
      ) as ReadableStream<Uint8Array>,
    write: async (key, body, meta) => {
      const whole = body instanceof Uint8Array ? body : new Uint8Array(await new Response(body).arrayBuffer());
      const headers = { [META]: encodeURIComponent(JSON.stringify(meta)) };
      const answer = await ask("PUT", place(key), { headers, body: whole as never });
      return { size: whole.length, etag: (answer.headers.get("etag") ?? "").replaceAll('"', ""), uploaded: Date.now(), ...meta };
    },
    delete: async (keys) => drop(keys.map(place)),
    keys: async (prefix) =>
      (await list(place(prefix)))
        .map((key) => decodeURIComponent(key.slice("blobs/".length)))
        .toSorted((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b))),
  };
  return { log, blobs };
}
