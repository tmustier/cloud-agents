import { cachedMedia, fileCacheKey, MAX_EDGE_CACHE_BYTES } from "./edge-cache";
import { fileAnswer, isDrawn, noSuchPart, partOf, pictureAnswer } from "./downloads";
import { isLivePage, livePageAnswer } from "./live-page";
import { parseMapView } from "./map-view";
import { countsOf, filesOf, hasPicture, sharedParts } from "./shared-chat";
import type { KeptFile, SharedChat, SharedCounts, SharedMap } from "./shared-chat";
import { entryThumb, fileThumb, parseThumbVariant } from "./thumbs";
import type { TimelineEntry } from "./timeline";

/** Another label than any portal's, which ends in a port. */
const HOST = "shared";
const TOKEN = /^[\w-]{22}$/;

export type SharedLink = { agent: string; title: string; token: string; at: number } & SharedCounts;

export type SharedRequest = { token: string; base: string; rest: string };

/** The address of a shared chat, on the portals' domain when there is one, as Cloudflare Access can guard the page's own. */
export function sharedRequest(url: URL, portalDomain: string): SharedRequest | undefined {
  const isOwnHost =
    portalDomain !== "" && url.hostname.toLowerCase() === `${HOST}.${portalDomain.toLowerCase()}`;
  const [, prefix = "", token = "", rest = ""] =
    (isOwnHost ? /^()\/([^/]+)(\/.*)?$/ : /^(\/s)\/([^/]+)(\/.*)?$/).exec(url.pathname) ?? [];
  return isOwnHost || prefix !== "" ? { token, base: `${prefix}/${token}`, rest } : undefined;
}

export const sharedUrl = (token: string, origin: string, portalDomain: string): string =>
  portalDomain === ""
    ? `${origin}/s/${token}`
    : `https://${HOST}.${portalDomain.toLowerCase()}/${token}`;

const linksOf = (owner: string) => `shared-links/${owner}/`;
const linkKey = (owner: string, agent: string) => `${linksOf(owner)}${agent}`;
const chatKey = (token: string) => `shared-chats/${token}`;

function newToken(): string {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("base64url");
}

type Files = Pick<R2Bucket, "get" | "put" | "delete">;

async function readLink(
  files: Pick<R2Bucket, "get">,
  owner: string,
  agent: string,
): Promise<Partial<SharedLink> | undefined> {
  const kept = await files.get(linkKey(owner, agent));
  return kept === null ? undefined : kept.json<Partial<SharedLink>>();
}

const isShared = (link: Partial<SharedLink> | undefined): link is SharedLink =>
  link?.token !== undefined && link.at !== undefined;

export async function sharedLink(
  files: Pick<R2Bucket, "get">,
  owner: string,
  agent: string,
): Promise<SharedLink | undefined> {
  const link = await readLink(files, owner, agent);
  return isShared(link) ? link : undefined;
}

/** All of an owner's links, the newest first. */
export async function sharedLinks(
  files: Pick<R2Bucket, "get" | "list">,
  owner: string,
): Promise<Array<SharedLink>> {
  const prefix = linksOf(owner);
  const agents: Array<string> = [];
  let cursor: string | undefined;
  do {
    const page = await files.list({ prefix, ...(cursor !== undefined && { cursor }) });
    agents.push(...page.objects.map(({ key }) => key.slice(prefix.length)));
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor !== undefined);
  const links = await Promise.all(agents.map((agent) => readLink(files, owner, agent)));
  return links.filter(isShared).sort((a, b) => b.at - a.at);
}

/** The token that stands for the chat from now on, however many ask for its first one at once. */
async function claimToken(files: Files, owner: string, agent: string): Promise<string> {
  const known = (await readLink(files, owner, agent))?.token;
  if (known !== undefined) {
    return known;
  }
  const token = newToken();
  const claimed = await files.put(linkKey(owner, agent), JSON.stringify({ token }), {
    onlyIf: new Headers({ "if-none-match": "*" }),
  });
  return claimed === null ? claimToken(files, owner, agent) : token;
}

async function readMap(files: Pick<R2Bucket, "get">, file: KeptFile) {
  const raw: unknown = await (await files.get(file.r2Key))?.json().catch(() => undefined);
  const parsed = parseMapView(raw);
  return "error" in parsed ? undefined : parsed.spec;
}

export async function shareChat(
  {
    files,
    fileOf,
  }: { files: Files; fileOf: (id: string) => Promise<(KeptFile & { owner: string }) | undefined> },
  of: { owner: string; agent: string; title: string },
  entries: ReadonlyArray<TimelineEntry>,
  names: ReadonlyMap<string, string>,
): Promise<SharedLink | undefined> {
  const parts = sharedParts(entries, names);
  if (!parts.some(({ kind }) => kind === "said" || kind === "answer")) {
    return undefined;
  }
  const kept: Record<string, KeptFile> = {};
  const keep = async (id: string): Promise<KeptFile | undefined> => {
    const file = await fileOf(id);
    if (file !== undefined) {
      const { name, contentType, size, r2Key } = file;
      kept[id] = { id, name, contentType, size, r2Key };
    }
    return kept[id];
  };
  const mapIds = new Set(parts.flatMap((part) => (part.kind === "map" ? [part.id] : [])));
  const maps: Record<string, SharedMap> = {};
  await Promise.all(
    filesOf(parts).map(async (id) => {
      const file = await keep(id);
      if (file === undefined || !mapIds.has(id)) {
        return;
      }
      const map = await readMap(files, file);
      if (map !== undefined) {
        const { title, subtitle, places } = map;
        maps[id] = { title, places, ...(subtitle !== undefined && { subtitle }) };
        await Promise.all(
          places.flatMap(({ photos }) =>
            photos?.[0] === undefined ? [] : [keep(photos[0].fileId)],
          ),
        );
      }
    }),
  );
  const at = Date.now();
  const token = await claimToken(files, of.owner, of.agent);
  const chat: SharedChat = { ...of, at, parts, files: kept, maps };
  const { agent, title } = of;
  const link: SharedLink = { agent, title, token, at, ...countsOf(parts) };
  await files.put(chatKey(token), JSON.stringify(chat));
  await files.put(linkKey(of.owner, of.agent), JSON.stringify(link));
  return link;
}

export async function unshareChat(files: Files, owner: string, agent: string): Promise<void> {
  const known = (await readLink(files, owner, agent))?.token;
  await files.delete(linkKey(owner, agent));
  if (known !== undefined) {
    await files.delete(chatKey(known));
  }
}

type Serving = {
  env: Pick<Parameters<typeof fileThumb>[0], "IMAGES"> & { FILES: Pick<R2Bucket, "get" | "put"> };
  isActive: (owner: string) => Promise<boolean>;
  picture: (agent: string, entry: number, index: number) => Promise<Response>;
  icon: () => Promise<Response>;
  page: (chat: SharedChat, base: string) => Promise<Response>;
  gone: () => Promise<Response>;
  ctx: Pick<ExecutionContext, "waitUntil">;
};

// Deleting the link's own record is what ends it, even while an update of the copy is being written.
async function openChat(
  token: string,
  { env, isActive }: Pick<Serving, "env" | "isActive">,
): Promise<SharedChat | undefined> {
  const kept = TOKEN.test(token) ? await env.FILES.get(chatKey(token)) : null;
  if (kept === null) {
    return undefined;
  }
  const chat = await kept.json<SharedChat>();
  const [link, active] = await Promise.all([
    readLink(env.FILES, chat.owner, chat.agent),
    isActive(chat.owner),
  ]);
  return link?.token === token && active ? chat : undefined;
}

const missing = () => new Response("This file is no longer available.", { status: 404 });

async function answerFile(
  request: Request,
  chat: SharedChat,
  file: KeptFile,
  serving: Serving,
): Promise<Response> {
  const { env, ctx } = serving;
  const as = new URL(request.url).searchParams.get("as");
  if (isLivePage(file.contentType) && as === "page") {
    if (request.headers.get("sec-fetch-dest") === "document") {
      return new Response("This page can only be opened in its thread.", { status: 403 });
    }
    const page = await env.FILES.get(file.r2Key);
    return page === null ? missing() : livePageAnswer(await page.text());
  }
  const isPicture = file.contentType.startsWith("image/");
  const range = request.headers.get("range");
  const variant = isPicture && range === null ? parseThumbVariant(as) : undefined;
  const part = partOf(range, file.size);
  if (part === "none") {
    return noSuchPart(file.size);
  }
  const isWhole = range === null && file.size <= MAX_EDGE_CACHE_BYTES;
  const answer = await cachedMedia(
    isWhole ? fileCacheKey(chat.owner, file.id, variant ?? "full") : undefined,
    async () => {
      const thumb = variant === undefined ? undefined : await fileThumb(env, file, variant);
      if (thumb !== undefined) {
        return { response: pictureAnswer(thumb, "image/webp"), size: thumb.byteLength };
      }
      const object = await env.FILES.get(file.r2Key, part === undefined ? {} : { range: part });
      if (object === null) {
        return { response: missing() };
      }
      const response = fileAnswer(object.body, file, part);
      if (variant !== undefined) {
        response.headers.set("x-image-original", "1");
      }
      return { response, size: file.size };
    },
    ctx,
  );
  if (answer.ok && isDrawn(file.contentType)) {
    answer.headers.set("content-disposition", "inline");
  }
  return answer;
}

const NOT_FOR_SEARCH = "noindex, nofollow, noarchive";

export async function answerShared(
  request: Request,
  { token, base, rest }: SharedRequest,
  serving: Serving,
): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("Not found", { status: 404 });
  }
  const chat = await openChat(token, serving);
  const answer = await (async () => {
    if (chat === undefined) {
      return serving.gone();
    }
    if (rest === "" || rest === "/") {
      return serving.page(chat, base);
    }
    if (rest === "/icon.png") {
      return serving.icon();
    }
    const [, id] = /^\/files\/([\w-]{1,100})$/.exec(rest) ?? [];
    const file = id === undefined || !Object.hasOwn(chat.files, id) ? undefined : chat.files[id];
    if (file !== undefined) {
      return answerFile(request, chat, file, serving);
    }
    const [, entry, index] = /^\/pictures\/(\d{1,15})-(\d{1,4})$/.exec(rest) ?? [];
    const picture = { entry: Number(entry), index: Number(index) };
    if (entry !== undefined && hasPicture(chat, picture)) {
      // Not from the edge's cache: a picture can be removed from a chat for the secret it shows.
      const original = await serving.picture(chat.agent, picture.entry, picture.index);
      return new URL(request.url).searchParams.get("as") === "thumb"
        ? entryThumb(serving.env, original, "thumb")
        : original;
    }
    return new Response("Not found", { status: 404 });
  })();
  const headers = new Headers(answer.headers);
  headers.set("x-robots-tag", NOT_FOR_SEARCH);
  headers.set("referrer-policy", "no-referrer");
  headers.set("cache-control", "no-store");
  return new Response(answer.body, { status: answer.status, headers });
}
