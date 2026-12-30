import { expect, it } from "vite-plus/test";
import { webRefusal, webRequest } from "../src/web.ts";
import { routes } from "./access-routes.ts";
import type { Route } from "./access-routes.ts";
import { fake, objects, worker } from "./node-worker.ts";
import { fc } from "./property.ts";

const origin = "https://agents.example";
const env = fake<Env>({
  OWNER: "ada",
  API_TOKEN: "test-bootstrap",
  DOMAIN: "agents.example",
  PORTAL_DOMAIN: "portals.example",
  ACCESS_TEAM_DOMAIN: "",
  ACCESS_AUD: "",
  ACCESS_EMAILS: "",
});
const ctx = fake<ExecutionContext>({});

function pageRequest(route: Route, from: string | undefined, socket: boolean) {
  const url = new URL(`/api${route.path}`, origin);
  const page = webRequest(url, true);
  if (page?.kind !== "api") {
    throw new Error(`${url} does not reach the API`);
  }
  const request = new Request(url, {
    method: route.method,
    headers: {
      ...(from !== undefined && { origin: from }),
      ...(socket && { upgrade: "websocket" }),
    },
  });
  return webRefusal(request, page.url);
}

it("keeps every account route behind sign-in, including a page left open by another member", async () => {
  for (const { method, path } of routes) {
    for (const [url, headers] of [
      [path, {}],
      [`/api${path}`, { origin }],
      [`/api${path}`, { origin, authorization: "Bearer test-bootstrap", "x-page-owner": "bob" }],
    ] as const) {
      const answer = await worker.fetch(
        new Request(new URL(url, origin), { method, headers }),
        env,
        ctx,
      );
      expect(answer.status, `${method} ${url}`).toBe(401);
    }
  }
  expect(objects.Agent.getByName).not.toHaveBeenCalled();
  expect(objects.Control.getByName).not.toHaveBeenCalled();
});

it("offers the page just its own routes, and only from its own origin for changes and sockets", async () => {
  for (const route of routes) {
    for (const socket of [true, false]) {
      const offered = route.via === (socket ? "socket" : "page");
      const label = `${route.method} ${route.path}${socket ? " (socket)" : ""}`;
      expect(pageRequest(route, origin, socket) === undefined, label).toBe(offered);
      expect(pageRequest(route, undefined, socket) === undefined, label).toBe(
        offered && !socket && route.method === "GET",
      );
    }
  }
  await fc.assert(
    fc.property(
      fc.constantFrom(...routes),
      fc.oneof(
        fc.webUrl(),
        fc.constantFrom("null", "http://agents.example", `${origin}:8080`, `${origin}.example`),
      ),
      (route, from) => {
        const socket = route.via === "socket";
        const allowed =
          route.via !== "token" && (from === origin || (!socket && route.method === "GET"));
        expect(pageRequest(route, from, socket) === undefined).toBe(allowed);
      },
    ),
  );
});
