import { PassThrough, Readable } from "node:stream";
import { expect, it, vi } from "vite-plus/test";
import { cli } from "./clients-cli.ts";
import { fc } from "./property.ts";

function terminal(answers: Array<string>) {
  const screen: Array<string> = [];
  const raw: Array<boolean> = [];
  const input = Object.assign(new PassThrough(), {
    isTTY: true,
    setRawMode(on: boolean) {
      raw.push(on);
      if (on) {
        const answer = answers.shift();
        if (answer === undefined) {
          throw new Error("Unexpected prompt");
        }
        setImmediate(() => input.write(answer));
      }
    },
  });
  const output = Object.assign(new PassThrough(), { isTTY: true, columns: 100 });
  output.setEncoding("utf8").on("data", (line: string) => screen.push(line));
  vi.stubGlobal(
    "process",
    Object.create(process, { stdin: { value: input }, stderr: { value: output } }),
  );
  return { screen, raw };
}

it("login prints a link once, answers each prompt once and never echoes a hidden answer", async () => {
  const prompt = fc
    .record({ secret: fc.boolean(), value: fc.uuid() })
    .map(({ secret, value }) => ({ secret, text: `${secret ? "hidden" : "shown"}-${value}` }));
  await fc.assert(
    fc.asyncProperty(
      fc.array(prompt, { minLength: 1, maxLength: 6 }),
      fc.boolean(),
      async (prompts, success) => {
        const { screen, raw } = terminal(prompts.map(({ text }) => `${text}\r`));
        let step = 0;
        const run = await cli(["login", "openai-codex", "--link"], () => {
          const next = prompts[step++];
          return Response.json(
            next === undefined
              ? { state: success ? "done" : "failed", error: "expired" }
              : {
                  state: "waiting",
                  id: "flow",
                  open: { url: "https://auth.example" },
                  ask: { secret: next.secret, message: `Prompt ${step}:` },
                },
          );
        });
        expect(run.requests).toEqual([
          {
            method: "POST",
            path: "/logins",
            body: { provider: "openai-codex", method: "browser" },
          },
          ...prompts.map(({ text }) => ({
            method: "POST",
            path: "/logins/flow",
            body: { answer: text },
          })),
        ]);
        expect(raw).toEqual(prompts.flatMap(() => [true, false]));
        expect(run.out).toEqual([
          "Open https://auth.example",
          ...(success ? ["Signed in to openai-codex"] : []),
        ]);
        expect(run.code).toBe(success ? 0 : 1);
        for (const [index, { secret, text }] of prompts.entries()) {
          expect(screen.join("")).toContain(`Prompt ${index + 1}:`);
          if (secret) {
            expect(screen.join("")).not.toContain(text);
          }
        }
      },
    ),
  );
});

it("a piped secret preserves UTF-8 across chunks, its use and every selected repository, without printing the value", async () => {
  const repos = fc.uniqueArray(fc.constantFrom("demo/blog", "demo/shop", "demo/weather"));
  const use = fc.oneof(
    fc.constant({ flags: ["--env"], saved: { kind: "env" } }),
    fc.boolean().map((approve) => ({
      flags: ["--typed", approve ? "--approve" : "--no-approve"],
      saved: { kind: "typed", form: "text", approve },
    })),
    fc
      .uniqueArray(fc.constantFrom("one.example", "two.example/api", "*.three.example"), {
        minLength: 1,
      })
      .map((hosts) => ({
        flags: hosts.flatMap((host) => ["--host", host]),
        saved: { kind: "proxy", hosts },
      })),
  );
  await fc.assert(
    fc.asyncProperty(
      repos,
      use,
      fc.string({ unit: "grapheme" }),
      fc.nat(),
      async (selected, { flags, saved }, text, slot) => {
        const value = `  private-${text}🪁 `;
        const bytes = Buffer.from(`${value}\r\n`);
        const cut = slot % bytes.length;
        const stdin = Readable.from([bytes.subarray(0, cut), bytes.subarray(cut)], {
          objectMode: false,
        });
        vi.stubGlobal("process", Object.create(process, { stdin: { value: stdin } }));
        const scope = selected.flatMap((repo) => ["--repo", repo]);
        const run = await cli(["secrets", "set", "DEMO", ...scope, ...flags]);
        const [write] = run.requests;
        if (!write) {
          throw new Error(run.err.join("\n"));
        }
        const url = new URL(write.path, "https://worker.example");
        expect(run.requests).toHaveLength(1);
        expect(write.method).toBe("PUT");
        expect(url.pathname).toBe("/secrets/DEMO");
        expect(url.searchParams.getAll("repo")).toEqual(selected);
        expect(write.body).toEqual({ value, use: saved });
        expect([...run.out, ...run.err].join("\n")).not.toContain("private-");
        expect(run.code).toBe(0);
      },
    ),
  );
});

it("interrupting any card prompt restores the terminal without saving a partial value", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.integer({ min: 0, max: 3 }),
      fc.constantFrom("\u0003", "\u0004"),
      async (index, cancel) => {
        const before = ["0000", "01/99", "000"].slice(0, index);
        const { screen, raw } = terminal([...before.map((answer) => `${answer}\r`), cancel]);
        const run = await cli(["secrets", "set", "DEMO", "--card"]);
        expect(raw).toEqual([...before, cancel].flatMap(() => [true, false]));
        expect(run.code).toBe(1);
        expect(run.requests).toEqual([]);
        for (const answer of before) {
          expect(screen.join("")).not.toContain(answer);
        }
      },
    ),
  );
});
