import { afterEach, expect, it, vi } from "vite-plus/test";
import { fake, objects } from "./node-worker.ts";
import { JobEgress } from "../src/job-egress.ts";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("hands a redirect back to the job, so that a credential never follows it to another host", async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  const sent: Array<Request> = [];
  vi.stubGlobal("fetch", async (request: Request, init: RequestInit) => {
    sent.push(new Request(request, init));
    return Response.redirect("https://elsewhere.test/", 302);
  });
  objects.Control.getByName.mockReturnValue(fake({ secret: async () => "private" }));
  const egress = new JobEgress(
    fake({
      props: {
        owner: "ada",
        job: "nightly",
        allowedDomains: ["api.github.com"],
        credentials: [
          { host: "api.github.com", pathPrefix: "/", auth: "bearer", credential: "GITHUB" },
        ],
      },
      waitUntil() {},
    }),
    fake({ OWNER: "ada" }),
  );
  const response = await egress.fetch(new Request("https://api.github.com/repos"));
  expect(response.status).toBe(302);
  expect(sent).toHaveLength(1);
  expect(sent[0]?.redirect).toBe("manual");
  expect(sent[0]?.headers.get("authorization")).toBe("Bearer private");
});
