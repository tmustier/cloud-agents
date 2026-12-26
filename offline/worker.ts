import worker, { Agent as LiveAgent } from "../src/index.ts";
import { NoContainer } from "./no-container.ts";
import { outside } from "./outside.ts";
import { answerOffline } from "./sign-in.ts";

export { Control, Directory, Egress, Job, JobEgress, Runner } from "../src/index.ts";

globalThis.fetch = outside;

export class Agent extends LiveAgent {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env, new NoContainer());
  }
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    return answerOffline(request, env, (signedIn) => worker.fetch(signedIn, env, ctx));
  },
} satisfies ExportedHandler<Env>;
