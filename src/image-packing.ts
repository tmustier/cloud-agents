import { LifecycleCapability } from "agents/lifecycle";
import type { LifecycleJobOutcome } from "agents/lifecycle";
import type { ChunkKey } from "./images";
import { formatError, isJsonObject } from "./parse";
import type { Sql } from "./sql";

const PACKING = "image-packing";
const PROGRESS = "imagePacking";
// agent-default (not a user rule): 2026-12-29 — pieces of about 750 KB each, rewritten in one call to an agent.
const PIECES_PER_CALL = 16;
// agent-default (not a user rule): 2026-12-30 — how often to look again whether images have gone to R2 first.
const WAIT_MS = 30 * 60_000;

type Progress = { agentId: string; after: ChunkKey | null } | "done";

export type PackingAgents = {
  /** Packs some of an agent's image pieces; where to go on from, or null once it has none left as text. */
  pack(agentId: string, limit: number, after: ChunkKey | null): Promise<ChunkKey | null>;
};

function parseProgress(value: unknown): Progress | undefined {
  if (value === "done") {
    return value;
  }
  if (!isJsonObject(value) || typeof value["agentId"] !== "string") {
    return undefined;
  }
  const after = value["after"];
  if (
    isJsonObject(after) &&
    typeof after["imageId"] === "string" &&
    typeof after["seq"] === "number"
  ) {
    return { agentId: value["agentId"], after: { imageId: after["imageId"], seq: after["seq"] } };
  }
  return { agentId: value["agentId"], after: null };
}

/**
 * Goes once through every agent of this Control and has it keep the images it stored as base64 text as bytes, which
 * new images are kept as already: a quarter less of Durable Object storage, with every image as it was.
 */
export class ImagePacking extends LifecycleCapability {
  readonly #sql: Sql;
  readonly #kv: Pick<SyncKvStorage, "get" | "put">;
  readonly #agents: PackingAgents;
  readonly #isReady: () => boolean;

  /** Packs once `isReady`: after images that go to R2 went, as packing them would be wasted. */
  constructor(
    sql: Sql,
    kv: Pick<SyncKvStorage, "get" | "put">,
    agents: PackingAgents,
    isReady: () => boolean = () => true,
  ) {
    super(PACKING);
    this.#sql = sql;
    this.#kv = kv;
    this.#agents = agents;
    this.#isReady = isReady;
  }

  override async onStart(): Promise<void> {
    if (this.#progress() !== "done" && this.lifecycle.jobs.get(PACKING) === undefined) {
      await this.lifecycle.jobs.push({
        id: PACKING,
        fn: PACKING,
        time: Date.now(),
        singleflight: true,
      });
    }
  }

  async onJob(): Promise<LifecycleJobOutcome> {
    const progress = this.#progress();
    if (progress === "done") {
      return undefined;
    }
    if (!this.#isReady()) {
      return { rescheduleAt: Date.now() + WAIT_MS };
    }
    const agentId = this.#agentFrom(progress?.agentId ?? "");
    if (agentId === undefined) {
      this.#kv.put(PROGRESS, "done");
      return undefined;
    }
    const after = progress?.agentId === agentId ? progress.after : null;
    let next: Progress;
    try {
      const packed = await this.#agents.pack(agentId, PIECES_PER_CALL, after);
      next =
        packed === null
          ? { agentId: this.#agentAfter(agentId) ?? "", after: null }
          : { agentId, after: packed };
    } catch (error) {
      // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
      console.log(
        JSON.stringify({ event: "image_packing_failed", agentId, error: formatError(error) }),
      );
      next = { agentId: this.#agentAfter(agentId) ?? "", after: null };
    }
    if (next.agentId === "") {
      this.#kv.put(PROGRESS, "done");
      return undefined;
    }
    this.#kv.put(PROGRESS, next);
    return "yield";
  }

  #progress(): Progress | undefined {
    return parseProgress(this.#kv.get(PROGRESS));
  }

  #agentFrom(id: string): string | undefined {
    const [row] = this.#sql
      .exec<{ id: string }>("SELECT id FROM agents WHERE id >= ? ORDER BY id LIMIT 1", id)
      .toArray();
    return row?.id;
  }

  #agentAfter(id: string): string | undefined {
    const [row] = this.#sql
      .exec<{ id: string }>("SELECT id FROM agents WHERE id > ? ORDER BY id LIMIT 1", id)
      .toArray();
    return row?.id;
  }
}
