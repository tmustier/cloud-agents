import { createHmac } from "node:crypto";
import { beforeEach, expect, it, vi } from "vite-plus/test";
import { signSlackRequest } from "../src/slack.ts";
import { WEBHOOK_EVENTS } from "../src/github-watch.ts";
import { api, notObject } from "./input-request.ts";
import { fake, objects } from "./node-worker.ts";
import { fc } from "./property.ts";

const key = "offline-webhook";
const wake = vi.fn();

beforeEach(() => {
  objects.Control.getByName.mockReturnValue(
    fake({
      gitHubHook: (id: number) => (id === 12 ? { repo: "orchard/tools", secret: key } : undefined),
      cloudflareAlertsSecret: () => key,
      slackSigningSecret: () => key,
      gitHubNews: wake,
      workerFailed: wake,
    }),
  );
  objects.Directory.getByName.mockReturnValue(fake({ resolveSlackUser: wake }));
});

const github = (event: string, body: string, hook = "12") =>
  api("POST", "/github/events/ada", body, {
    "x-github-event": event,
    "x-github-hook-id": hook,
    "x-hub-signature-256": `sha256=${createHmac("sha256", key).update(body).digest("hex")}`,
  });

const cloudflare = (body: string) =>
  api("POST", "/cloudflare/events/ada", body, { "cf-webhook-auth": key });

async function slack(path: string, body: string) {
  const timestamp = String(Math.floor(Date.now() / 1000));
  return api("POST", `/slack/${path}`, body, {
    "x-slack-request-timestamp": timestamp,
    "x-slack-signature": await signSlackRequest(key, timestamp, body),
  });
}

it("rejects or ignores a signed notification that isn't a JSON object, without waking anyone", async () => {
  await fc.assert(
    fc.asyncProperty(fc.constantFrom(...WEBHOOK_EVENTS), notObject, async (event, body) => {
      wake.mockClear();
      expect((await github(event, body)).status).toBe(400);
      expect((await cloudflare(body)).status).toBe(400);
      expect([200, 400]).toContain((await slack("events", body)).status);
      expect(
        (await slack("interactions", new URLSearchParams({ payload: body }).toString())).status,
      ).toBe(200);
      expect(wake).not.toHaveBeenCalled();
    }),
  );
});

const badField = fc.oneof(
  fc.constant({ toString: null }),
  fc.array(fc.jsonValue()),
  fc.dictionary(fc.string(), fc.jsonValue()),
);

it("an object in place of a comment id, closing time or error title isn't news", async () => {
  await fc.assert(
    fc.asyncProperty(badField, async (value) => {
      wake.mockClear();
      const thread = { number: 1, closed_at: value };
      const comment = {
        user: { login: "dev", type: "User" },
        author_association: "MEMBER",
        id: value,
        pull_request_review_id: value,
      };
      for (const [event, action] of [
        ["issues", "closed"],
        ["pull_request", "closed"],
        ["issue_comment", "created"],
        ["pull_request_review", "submitted"],
        ["pull_request_review_comment", "created"],
      ] as const) {
        const body = JSON.stringify({
          action,
          pull_request: thread,
          issue: thread,
          comment,
          review: comment,
        });
        expect((await github(event, body)).status).toBe(200);
      }
      const issue = { title: value, services: [{ name: "shop" }] };
      expect(
        (
          await cloudflare(
            JSON.stringify({
              alert_type: "workers_observability_real_time_issue",
              event_id: "one",
              data: { issue },
            }),
          )
        ).status,
      ).toBe(200);
      expect(wake).not.toHaveBeenCalled();
    }),
  );
});

it("a signed pull closure carries the exact time and verdict to the watcher", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.integer({ min: 1, max: 1_000_000 }),
      fc.date({ min: new Date("2010-01-01"), max: new Date("2040-01-01"), noInvalidDate: true }),
      fc.boolean(),
      async (number, when, merged) => {
        wake.mockClear();
        const pull = { number, closed_at: when.toISOString(), merged };
        const response = await github(
          "pull_request",
          JSON.stringify({ action: "closed", pull_request: pull }),
        );
        expect(response.ok).toBe(true);
        expect(wake).toHaveBeenCalledExactlyOnceWith(
          "orchard/tools",
          expect.objectContaining({ number, closure: { at: when.getTime(), merged } }),
        );
      },
    ),
  );
});

it("other spellings of a number do not select a GitHub hook", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.oneof(
        fc.string(),
        fc.constantFrom("", "12.5", "1.2e1", "0xc", "+12", "12.000000000000000001", "Infinity"),
      ),
      async (given) => {
        const id = given.trim();
        if (/^\d+$/.test(id)) {
          return;
        }
        wake.mockClear();
        const answer = await github("status", JSON.stringify({ sha: "abc", state: "success" }), id);
        expect(answer.status).toBe(401);
        expect(wake).not.toHaveBeenCalled();
      },
    ),
  );
});
