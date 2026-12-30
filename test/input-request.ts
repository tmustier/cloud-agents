import { fake, worker } from "./node-worker.ts";
import { fc } from "./property.ts";

export const env = fake<Env>({
  OWNER: "ada",
  API_TOKEN: "offline",
  DOMAIN: "agents.example",
  PORTAL_DOMAIN: "portals.example",
  WORKER_ORIGIN: "",
  TIME_ZONE: "UTC",
  FILES: { resumeMultipartUpload: () => ({}) },
});

export function api(
  method: string,
  path: string,
  body?: string,
  headers?: Record<string, string>,
): Promise<Response> {
  const origin = `https://${env.DOMAIN}`;
  return worker.fetch(
    new Request(new URL(path, origin), {
      method,
      headers: { authorization: `Bearer ${env.API_TOKEN}`, origin, ...headers },
      body,
    }),
    env,
    fake<ExecutionContext>({ waitUntil() {} }),
  );
}

export const notObject = fc.oneof(
  fc.constantFrom("null", "true", "false", "\n", "[", "not JSON"),
  fc.string({ unit: "grapheme" }).map((text) => JSON.stringify(text)),
  fc.array(fc.jsonValue(), { maxLength: 3 }).map((items) => JSON.stringify(items)),
  fc.integer().map(String),
  fc.tuple(fc.jsonValue(), fc.nat()).map(([value, at]) => {
    const whole = JSON.stringify({ value });
    return whole.slice(0, 1 + (at % (whole.length - 1)));
  }),
);
