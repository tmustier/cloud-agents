import worker, { Agent as LiveAgent } from "../src/index.ts";
import { NoContainer } from "./no-container.ts";
import { outside } from "./outside.ts";
import { slackCalls } from "./slack.ts";
import { answerOffline } from "./sign-in.ts";

export {
  Control,
  Directory,
  Egress,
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
  longToolMs: 3000,
  cooldownMs: 1000,
};

export class Agent extends LiveAgent {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env, new NoContainer(), WATCHDOG);
  }
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    if (
      new URL(request.url).pathname === "/offline/slack" &&
      request.headers.get("authorization") === `Bearer ${env.API_TOKEN}`
    ) {
      return Response.json(slackCalls);
    }
    return answerOffline(request, env, (signedIn) => worker.fetch(signedIn, env, ctx));
  },
} satisfies ExportedHandler<Env>;
