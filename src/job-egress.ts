import { AwsV4Signer } from "aws4fetch";
import { WorkerEntrypoint, exports } from "cloudflare:workers";
import { controlNameForOwner } from "./auth";
import { isDomainAllowed, sanitizeEgressPath } from "./egress-policy";
import type { EgressLogEntry } from "./egress-policy";
import { chatgptAccount, isUnderPrefix } from "./job-spec";
import type { JobCredential } from "./job-spec";

export type JobEgressProps = {
  readonly owner: string;
  readonly job: string;
  readonly allowedDomains: ReadonlyArray<string>;
  readonly credentials: ReadonlyArray<JobCredential>;
};

/** Everything a scheduled job's container sends: only to its allowed hosts, with its credentials added here. */
export class JobEgress extends WorkerEntrypoint<Env, JobEgressProps> {
  override async fetch(request: Request): Promise<Response> {
    const started = Date.now();
    const url = new URL(request.url);
    const { response, credential, allowed } = await this.#send(url, request);
    const entry: EgressLogEntry = {
      owner: this.ctx.props.owner,
      agentId: `job:${this.ctx.props.job}`,
      ts: started,
      method: request.method,
      scheme: url.protocol.replace(/:$/, ""),
      host: url.hostname.toLowerCase(),
      path: sanitizeEgressPath(url),
      status: response.status,
      allowed,
      durationMs: Date.now() - started,
    };
    if (credential !== undefined) {
      entry.credential = credential;
    }
    // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
    console.log(JSON.stringify({ event: "job_egress", ...entry }));
    return response;
  }

  async #send(
    url: URL,
    request: Request,
  ): Promise<{ response: Response; credential?: string; allowed: boolean }> {
    const host = url.hostname.toLowerCase();
    if (url.protocol !== "https:" || !isDomainAllowed(host, this.ctx.props.allowedDomains)) {
      return {
        response: new Response(`Blocked by the job's egress allowlist: ${host}`, { status: 403 }),
        allowed: false,
      };
    }
    const rules = this.ctx.props.credentials.filter((rule) => rule.host === host);
    const rule = rules.find(({ pathPrefix }) => isUnderPrefix(url.pathname, pathPrefix));
    if (rules.length > 0 && rule === undefined) {
      return {
        response: new Response(`Not one of the job's paths on ${host}`, { status: 403 }),
        allowed: false,
      };
    }
    try {
      const forwarded =
        rule === undefined ? new Request(url, request) : await this.#authorise(url, request, rule);
      // Redirects return to the job, so a credential never follows one to another host.
      const response = await fetch(forwarded, { redirect: "manual" });
      return rule === undefined
        ? { response, allowed: true }
        : { response, allowed: true, credential: rule.credential };
    } catch {
      return {
        response: new Response(`Upstream request failed: ${host}`, { status: 502 }),
        allowed: true,
      };
    }
  }

  async #authorise(url: URL, request: Request, rule: JobCredential): Promise<Request> {
    const { owner } = this.ctx.props;
    const control = exports.Control.getByName(controlNameForOwner(owner, this.env.OWNER));
    if (rule.auth === "chatgpt") {
      const access = await control.renewedSecret(owner, rule.credential);
      const account = access === undefined ? undefined : chatgptAccount(access);
      if (access === undefined || account === undefined) {
        throw new Error(`No ChatGPT sign-in ${rule.credential}`);
      }
      const forwarded = new Request(url, request);
      forwarded.headers.set("authorization", `Bearer ${access}`);
      forwarded.headers.set("chatgpt-account-id", account);
      return forwarded;
    }
    const secret = await control.secret(owner, rule.credential);
    if (secret === undefined) {
      throw new Error(`No credential ${rule.credential}`);
    }
    const forwarded = new Request(url, request);
    if (rule.auth === "s3") {
      await signS3(url, forwarded, secret);
    } else {
      forwarded.headers.set(
        "authorization",
        rule.auth === "bearer" ? `Bearer ${secret}` : `Basic ${btoa(`x-access-token:${secret}`)}`,
      );
    }
    return forwarded;
  }
}

async function signS3(url: URL, request: Request, secret: string): Promise<void> {
  const split = secret.indexOf(":");
  const headers = new Headers();
  for (const [name, value] of request.headers) {
    if (name.startsWith("x-amz-") && name !== "x-amz-date" && name !== "x-amz-security-token") {
      headers.set(name, value);
    }
  }
  // The body is streamed through, and TLS already protects it on both legs.
  if (!headers.get("x-amz-content-sha256")?.startsWith("STREAMING-UNSIGNED-")) {
    headers.set("x-amz-content-sha256", "UNSIGNED-PAYLOAD");
  }
  const signed = await new AwsV4Signer({
    method: request.method,
    url: url.toString(),
    headers,
    accessKeyId: secret.slice(0, split),
    secretAccessKey: secret.slice(split + 1),
    service: "s3",
    region: "auto",
  }).sign();
  request.headers.delete("x-amz-security-token");
  for (const [name, value] of signed.headers) {
    request.headers.set(name, value);
  }
}
