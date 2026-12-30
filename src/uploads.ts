import { formatError, isJsonObject } from "./parse";
import type { AgentRecord, FileRecord } from "./protocol";
import { FILE_ID, partSizeFor } from "./upload-parts";
import type { BegunUpload, UploadedPart } from "./upload-parts";

type By = { owner: string; to: Pick<AgentRecord, "id" | "owner"> | undefined };
type Kept = Pick<FileRecord, "id" | "name" | "contentType" | "size">;
type Host = { files: R2Bucket; register: (owner: string, record: FileRecord) => Promise<void> };

const json = (value: unknown, status = 200): Response => Response.json(value, { status });
const ownerOf = (by: By): string => by.to?.owner ?? by.owner;
const keyOf = (by: By, id: string): string => `files/${ownerOf(by)}/${id}`;
const nameIn = (url: URL): string =>
  (url.searchParams.get("name") ?? "").replaceAll(/[\p{Cc}/\\]/gu, "_").slice(0, 200);
const typeOf = (request: Request): string =>
  request.headers.get("content-type") ?? "application/octet-stream";

const aboutOf = (by: By, name: string, contentType: string) => ({
  httpMetadata: { contentType },
  customMetadata: { owner: ownerOf(by), name },
});

async function keep(by: By, file: Kept, { register }: Host): Promise<Response> {
  const owner = ownerOf(by);
  await register(owner, {
    ...file,
    owner,
    requester: by.owner,
    agentId: "",
    ...(by.to !== undefined && { targetAgentId: by.to.id }),
    r2Key: keyOf(by, file.id),
    createdAt: Date.now(),
  });
  return json(file, 201);
}

const lengthOf = (request: Request): number | undefined => {
  const length = request.headers.get("content-length");
  const size = Number(length);
  return length === null || !Number.isSafeInteger(size) ? undefined : size;
};

/** Keeps a file that comes whole, in one request. */
export async function uploadWhole(
  request: Request,
  url: URL,
  by: By,
  host: Host,
): Promise<Response> {
  const name = nameIn(url);
  if (name === "") {
    return json({ error: "name is required" }, 400);
  }
  const size = lengthOf(request);
  if (size === undefined) {
    return json({ error: "content-length is required" }, 411);
  }
  const file = { id: crypto.randomUUID(), name, contentType: typeOf(request), size };
  const body = request.body?.pipeThrough(new FixedLengthStream(size)) ?? new Uint8Array();
  await host.files.put(keyOf(by, file.id), body, aboutOf(by, name, file.contentType));
  return keep(by, file, host);
}

function partsIn(body: unknown): Array<R2UploadedPart> | undefined {
  const given = isJsonObject(body) && Array.isArray(body["parts"]) ? body["parts"] : [];
  const parts = given.flatMap((one) =>
    isJsonObject(one) && typeof one["part"] === "number" && typeof one["etag"] === "string"
      ? [{ partNumber: one["part"], etag: one["etag"] }]
      : [],
  );
  return parts.length === given.length && parts.length > 0 ? parts : undefined;
}

/**
 * A file too large for one request comes in parts, which R2 puts together:
 * `POST /files/parts?name=&size=`, `PUT /files/:id/parts/:number?upload=`, then `POST /files/:id/whole?upload=`.
 * `DELETE /files/:id/parts?upload=` gives it up; R2 itself does so after a week. Undefined for any other request.
 */
export async function uploadInParts(
  request: Request,
  url: URL,
  path: ReadonlyArray<string>,
  by: By,
  host: Host,
): Promise<Response | undefined> {
  const { method } = request;
  if (method === "POST" && path.length === 1 && path[0] === "parts") {
    const name = nameIn(url);
    const size = Number(url.searchParams.get("size"));
    if (name === "" || !Number.isSafeInteger(size) || size <= 0) {
      return json({ error: "name and size are required" }, 400);
    }
    const id = crypto.randomUUID();
    const begun = await host.files.createMultipartUpload(
      keyOf(by, id),
      aboutOf(by, name, typeOf(request)),
    );
    const answer: BegunUpload = { id, upload: begun.uploadId, partSize: partSizeFor(size) };
    return json(answer, 201);
  }
  const [id = "", step, number] = path;
  const upload = url.searchParams.get("upload");
  if (!FILE_ID.test(id) || upload === null || (step !== "parts" && step !== "whole")) {
    return undefined;
  }
  const begun = host.files.resumeMultipartUpload(keyOf(by, id), upload);
  if (method === "PUT" && step === "parts" && path.length === 3) {
    const size = lengthOf(request);
    if (size === undefined || request.body === null || !/^[1-9]\d{0,4}$/.test(number ?? "")) {
      return json({ error: "a part needs its number and content-length" }, 400);
    }
    const { etag } = await begun.uploadPart(
      Number(number),
      request.body.pipeThrough(new FixedLengthStream(size)),
    );
    const answer: UploadedPart = { part: Number(number), etag };
    return json(answer);
  }
  if (method === "DELETE" && step === "parts" && path.length === 2) {
    await begun.abort();
    return json({ deleted: id });
  }
  if (method !== "POST" || step !== "whole" || path.length !== 2) {
    return undefined;
  }
  const parts = partsIn(await request.json().catch(() => undefined));
  if (parts === undefined) {
    return json({ error: "parts are required" }, 400);
  }
  let problem = "";
  try {
    await begun.complete(parts);
  } catch (error) {
    problem = formatError(error);
  }
  // Also there when it was put together before and only the answer got lost.
  const whole = await host.files.head(keyOf(by, id));
  if (whole === null) {
    return json({ error: `The parts couldn’t be put together: ${problem}` }, 409);
  }
  const file = {
    id,
    name: whole.customMetadata?.["name"] ?? "file",
    contentType: whole.httpMetadata?.contentType ?? "application/octet-stream",
    size: whole.size,
  };
  return keep(by, file, host);
}
