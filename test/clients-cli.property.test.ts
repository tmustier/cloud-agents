import type { JsonObject } from "@earendil-works/pi-durable";
import { expect, it } from "vite-plus/test";
import { cli } from "./clients-cli.ts";
import { fc } from "./property.ts";

const word = fc.oneof(
  fc.string({ unit: "grapheme", maxLength: 12 }),
  fc.constantFrom(
    "",
    "\t",
    "--",
    "--queue",
    "--wait",
    "--name",
    "--request-id",
    "a\nb",
    "هنا",
    "👩🏾‍💻",
  ),
);
const words = fc.array(word, { maxLength: 9 });

it("start sends the chosen settings and every word after the task begins", async () => {
  const options = fc.shuffledSubarray<[string, string]>([
    ["--name", "New 🪁"],
    ["--model", "example/model"],
    ["--speed", "fast"],
    ["--thinking", "high"],
    ["--project", "one"],
    ["--repo", "demo/site@branch"],
    ["--sandbox-provider", "cloudflare"],
    ["--profile", "Work"],
    ["--network", "off"],
    ["--allow-domain", "one.example"],
    ["--allow-domain", "two.example"],
  ]);
  await fc.assert(
    fc.asyncProperty(options, fc.boolean(), words, async (flags, explicit, tail) => {
      const task = explicit ? tail : ["Explain", ...tail];
      const run = await cli(
        ["start", ...flags.flat(), ...(explicit ? ["--"] : []), ...task],
        ({ path }) =>
          Response.json(
            path === "/models"
              ? { models: [{ id: "example/model" }] }
              : path === "/projects"
                ? { projects: [{ name: "One", id: "project-1" }] }
                : { id: "agent", operationId: "op" },
          ),
      );
      if (!task.join(" ").trim()) {
        expect(run.code).toBe(1);
        expect(run.requests).toEqual([]);
        return;
      }
      const body: JsonObject = { task: task.join(" ") };
      const hosts: Array<string> = [];
      for (const [flag, value] of flags) {
        if (flag === "--allow-domain") {
          hosts.push(value);
        } else if (flag === "--project") {
          body["project"] = "project-1";
        } else if (flag === "--sandbox-provider") {
          body["sandboxProvider"] = value;
        } else {
          body[flag.slice(2)] = value;
        }
      }
      if (hosts.length) {
        body["allowedDomains"] = hosts;
      }
      expect(run.err).toEqual([]);
      expect(run.requests.filter(({ method }) => method !== "GET")).toEqual([
        { method: "POST", path: "/agents", body },
      ]);
    }),
  );
});

it("an uncertain send gives a retry id for exactly the same words and delivery mode", async () => {
  await fc.assert(
    fc.asyncProperty(fc.uuid(), fc.boolean(), words, async (agent, queue, tail) => {
      const args = [...(queue ? ["--queue"] : []), "--", agent, "Say", ...tail];
      const lost = await cli(["send", ...args], () => {
        throw new TypeError("offline");
      });
      expect(lost.code).toBe(1);
      const retry = /--request-id (\S+)/.exec(lost.err.join("\n"))?.[1];
      if (!retry) {
        throw new Error("Missing retry id");
      }
      const sent = await cli(["send", "--request-id", retry, ...args], () =>
        Response.json({
          operationId: "op",
        }),
      );
      expect(sent.requests).toEqual(lost.requests);
      expect(sent.requests).toEqual([
        {
          method: "POST",
          path: `/agents/${agent}/messages`,
          body: { id: `cli:${retry}`, steer: !queue, text: ["Say", ...tail].join(" ") },
        },
      ]);
      expect(sent.out).toEqual(["op"]);
    }),
  );
});

it("wait follows one operation through lost polls and progress; only an answer succeeds", async () => {
  const poll = fc.record({
    lost: fc.constantFrom("no", "timeout", "offline"),
    progress: fc.constantFrom("running", "approval", "unavailable"),
  });
  const final = fc.oneof(
    fc.record({ status: fc.constant("done"), text: word }),
    fc.record({
      status: fc.constant("unanswered"),
      reason: fc.constantFrom("aborted", "not_found"),
    }),
  );
  await fc.assert(
    fc.asyncProperty(
      fc.array(poll, { maxLength: 6 }),
      final,
      word,
      async (polls, result, suffix) => {
        const op = `cli:${suffix}`;
        const waiting = `/agents/agent/wait/${encodeURIComponent(op)}?timeout=25000`;
        const steps: Array<{ path: string; reply: Response | "offline" | "timeout" }> = [];
        const progress: Array<string> = [];
        for (const { lost, progress: status } of polls) {
          if (lost !== "no") {
            steps.push({
              path: waiting,
              reply: lost,
            });
          }
          steps.push(
            {
              path: waiting,
              reply: Response.json({ status: "running" }, { status: 202 }),
            },
            {
              path: "/agents/agent",
              reply:
                status === "unavailable"
                  ? "offline"
                  : Response.json({ pendingApprovals: status === "approval" ? 1 : 0, status }),
            },
          );
          if (progress.at(-1) !== status) {
            progress.push(status);
          }
        }
        steps.push({ path: waiting, reply: Response.json(result) });
        let at = 0;
        const run = await cli(["wait", "agent", op], () => {
          const reply = steps[at++]?.reply;
          if (reply === "timeout") {
            throw new DOMException("", "TimeoutError");
          }
          if (reply === "offline") {
            throw new TypeError("offline");
          }
          if (!reply) {
            throw new Error("Unexpected request");
          }
          return reply;
        });
        expect(run.requests).toEqual(steps.map(({ path }) => ({ method: "GET", path })));
        expect(
          run.err
            .filter((line) => /^(Still|Waiting)/.test(line))
            .map((line) =>
              line.includes("approval")
                ? "approval"
                : line.includes("unavailable")
                  ? "unavailable"
                  : "running",
            ),
        ).toEqual(progress);
        expect(run.out).toEqual(result.status === "done" ? [`\n${result.text}`] : []);
        expect(run.code).toBe(result.status === "done" ? 0 : 1);
        if (result.status === "unanswered") {
          expect(run.err.at(-1)).toContain(result.reason);
        }
      },
    ),
  );
});

it("pasting an approval handle selects that one call even when the keys are identical", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.uuid(),
      fc.nat(),
      fc.boolean(),
      words,
      async (agentId, task, allow, reason) => {
        const key = "a".repeat(64);
        const selected = { key, tool: "example", agentId, taskId: String(task) };
        const list = await cli(["approvals"], () =>
          Response.json([
            { ...selected, agentId: "another" },
            selected,
            { ...selected, taskId: String(task + 1) },
          ]),
        );
        const handle = list.out[1]?.split("\t")[0];
        if (!handle) {
          throw new Error("Missing approval handle");
        }
        const decision = await cli(allow ? ["approve", handle] : ["refuse", handle, ...reason]);
        expect(decision.requests).toEqual([
          {
            method: "POST",
            path: `/approvals/${key.slice(0, 8)}`,
            body: { agentId, taskId: String(task), allow, reason: allow ? "" : reason.join(" ") },
          },
        ]);
      },
    ),
  );
});
