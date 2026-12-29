import { execFileSync, spawnSync } from "node:child_process";
import { join } from "node:path";
import { expect, it } from "vite-plus/test";

it("starts with Node alone, which finds a file only by its whole name", () => {
  const cli = join(import.meta.dirname, "../cli/cloud-agents.ts");
  expect(execFileSync(process.execPath, [cli, "help"], { encoding: "utf8" })).toContain(
    "cloud-agents <command>",
  );
});

function run(args: Array<string>, reply: unknown = {}, input = "") {
  const mock = `globalThis.fetch=async(url,init)=>{ console.log(JSON.stringify({url,body:JSON.parse(init.body??"null")}));return Response.json(${JSON.stringify(reply)})}`;
  return runWith(args, mock, input);
}

function runWith(args: Array<string>, mock: string, input = "") {
  return spawnSync(
    process.execPath,
    [
      "--import",
      `data:text/javascript,${encodeURIComponent(mock)}`,
      join(import.meta.dirname, "../cli/cloud-agents.ts"),
      ...args,
    ],
    {
      encoding: "utf8",
      input,
      env: {
        ...process.env,
        CLOUD_AGENTS_URL: "https://worker.example",
        CLOUD_AGENTS_TOKEN: "offline",
      },
    },
  );
}
it("stops reading options at the task or agent and rejects empty messages", () => {
  expect(run(["start", "--name", "Agent", "fix", "--name", "of", "--wait"]).stdout).toContain(
    '"task":"fix --name of --wait"',
  );
  expect(
    run(["send", "--request-id", "same", "--", "agent", "--queue", "--force"]).stdout,
  ).toContain('"text":"--queue --force","steer":true,"id":"cli:same"');
  const misplaced = run(["send", "agent", "hi", "--wait"]);
  expect(misplaced.stderr).toContain("before the agent id");
  expect(misplaced.stdout).toBe("");
  expect(run(["send", "--", "agent", "hi", "--wait"]).stdout).toContain('"text":"hi --wait"');
  expect(run(["send", "agent"]).status).toBe(1);
  expect(run(["send", "--queue", "agent", "-"], {}, "hello").stdout).toContain(
    '"text":"hello","steer":false',
  );
});
it("fails when an operation never answered", () => {
  const result = run(["wait", "agent", "op"], { status: "unanswered", reason: "aborted" });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("unanswered: aborted");
});
it("distinguishes identical calls and shows which decisions have reached the agent", () => {
  const row = { key: "123456789", agentId: "agent", taskId: "1", tool: "mail", until: 1 };
  const list = run(
    ["approvals", "--all"],
    [
      row,
      { ...row, taskId: "2", withdrawnAt: 1 },
      { ...row, taskId: "3", decision: { allow: true } },
    ],
  );
  expect(list.stdout).toContain("12345678/agent/1");
  expect(list.stdout).toContain("withdrawn");
  expect(list.stdout).toContain("expired");
  expect(list.stdout).toContain("approved, not yet delivered");
  expect(run(["refuse", "12345678/agent/1", "later"]).stdout).toContain(
    '"agentId":"agent","taskId":"1","allow":false,"reason":"later"',
  );
});

function shell(messages: Array<{ type: string; code?: number; reason?: string }>) {
  const socket = `
    Object.assign(process.stdin, {isTTY:true, setRawMode(raw) {console.log('raw=' + raw)}});
    Object.assign(process.stdout, {isTTY:true, columns:100, rows:30});
    const every = globalThis.setInterval;
    globalThis.setInterval = (callback) => every(callback, 2);
    globalThis.WebSocket = class extends EventTarget {
      static OPEN = 1;
      static CLOSING = 2;
      static CLOSED = 3;
      readyState = 1;
      constructor() {
        super();
        setTimeout(() => process.exit(99), 500);
        queueMicrotask(() => {
          for (const frame of ${JSON.stringify(messages)}) {
            this.dispatchEvent(new MessageEvent('message', {data:JSON.stringify(frame)}));
          }
          this.readyState = WebSocket.CLOSING;
        });
      }
      send() {}
      close() {}
    }`;
  return runWith(["shell", "agent"], socket);
}

it("leaves a shell whose socket stays closing, even before the first frame", () => {
  const lost = shell([]);
  expect(lost.status).toBe(1);
  expect(lost.stderr).toContain("The connection was lost.");
  const failed = shell([{ type: "failed", reason: "machine unavailable" }]);
  expect(failed.status).toBe(1);
  expect(failed.stderr).toContain("machine unavailable");
  const exited = shell([{ type: "live" }, { type: "exit", code: 3 }]);
  expect(exited.status).toBe(3);
  expect(exited.stdout).toContain("raw=true\nraw=false");
  expect(exited.stderr).not.toContain("lost");
});
