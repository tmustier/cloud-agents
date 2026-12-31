import worker, { Agent as LiveAgent } from "../src/index.ts";
import { NoContainer } from "./no-container.ts";
import { outside } from "./outside.ts";
import { gmailCalls } from "./gmail.ts";
import { superhumanOutbox } from "./superhuman.ts";
import { release } from "./model.ts";
import { parseJsonObject } from "../src/parse.ts";
import { slackCalls } from "./slack.ts";
import { answerOffline } from "./sign-in.ts";

export {
  Control,
  Directory,
  Egress,
  GuestRelay,
  Job,
  JobEgress,
  Runner,
  Sessions,
  Speech,
} from "../src/index.ts";

globalThis.fetch = outside;

// agent-default (not a user rule): 2026-12-26 — short enough to see the watchdog act.
const WATCHDOG = {
  tickMs: 500,
  minRunMs: 1000,
  checkIntervalMs: 1000,
  longToolMs: 6000,
  cooldownMs: 1000,
};

export class Agent extends LiveAgent {
  override async start(...args: Parameters<LiveAgent["start"]>) {
    const [record] = args;
    if (record.requestId === "interrupt-start") {
      throw new Error("Start interrupted");
    }
    if (
      (record.requestId === "reset-start" || record.requestId === "reset-after-task") &&
      !this.ctx.storage.kv.get("reset")
    ) {
      if (record.requestId === "reset-after-task") {
        await super.start(...args);
      }
      this.ctx.storage.kv.put("reset", true);
      await this.ctx.storage.sync();
      this.ctx.abort(
        "Internal error in Durable Object storage caused object to be reset; reference = offline",
      );
    }
    return super.start(...args);
  }

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env, new NoContainer(), WATCHDOG);
  }
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    if (request.headers.get("authorization") === `Bearer ${env.API_TOKEN}`) {
      switch (new URL(request.url).pathname) {
        case "/offline/choice":
          return ctx.exports
            .Egress({ props: { owner: env.OWNER, agentId: "trial", target: "sandbox" } })
            .fetch(new Request("https://environment.cloud-agents.internal/choice"));
        case "/offline/release": {
          const { name } = parseJsonObject(await request.text());
          release(String(name));
          return Response.json({ ok: true });
        }
        case "/offline/slack":
          return Response.json(slackCalls);
        case "/offline/gmail":
          return Response.json(gmailCalls);
        case "/offline/superhuman":
          return Response.json(superhumanOutbox);
      }
    }
    return answerOffline(request, env, (signedIn) => worker.fetch(signedIn, env, ctx));
  },
} satisfies ExportedHandler<Env>;
