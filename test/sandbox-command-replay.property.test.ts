import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { Connection, localDaemon } from "@earendil-works/pi-env";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vite-plus/test";
import { CommandHistory, LastingEnv } from "../src/lasting-commands.ts";
import { fc } from "./property.ts";

it.runIf(process.platform === "linux")(
  "replays a real shell's merged output and exit to new daemons without repeating its writes",
  async () => {
    const fragment = fc.record({
      stderr: fc.boolean(),
      text: fc.oneof(
        fc.constantFrom("", "\n\r\t", "🦊 שלום", String.raw`'\%s'$`),
        fc.string({ unit: "grapheme", maxLength: 24 }),
      ),
    });
    await fc.assert(
      fc.asyncProperty(
        fc.array(fragment, { minLength: 1, maxLength: 7 }),
        fc.integer({ min: 0, max: 255 }),
        fc.integer({ min: 1, max: 3 }),
        async (parts, exit, followers) => {
          const cwd = await mkdtemp(join(tmpdir(), "replay-"));
          try {
            const expected = { output: parts.map(({ text }) => text).join(""), exit };
            const script = [
              "printf x >> starts",
              ...parts.map(
                ({ text, stderr }) =>
                  `printf '%s' '${Buffer.from(text).toString("base64")}' | base64 -d${stderr ? " >&2" : ""}`,
              ),
              `exit ${exit}`,
            ].join("\n");
            const run = async (isRestarted: boolean) => {
              const connection = new Connection({ command: [localDaemon()] });
              try {
                const env = new LastingEnv(
                  { connection, cwd, id: "one" },
                  { id: "run", isRestarted },
                  async () => {},
                  new CommandHistory(cwd),
                );
                let output = "";
                const result = await env.exec(
                  script,
                  {
                    onOutput: (text) => {
                      output += text;
                    },
                  },
                  BACKGROUND_CONTEXT,
                );
                if (!result.ok) {
                  throw result.error;
                }
                return { output, exit: result.value.exitCode };
              } finally {
                await connection.close();
              }
            };
            expect(await run(false)).toEqual(expected);
            const replayed = await Promise.all(Array.from({ length: followers }, () => run(true)));
            for (const replay of replayed) {
              expect(replay).toEqual(expected);
            }
            expect(await readFile(join(cwd, "starts"), "utf8")).toBe("x");
          } finally {
            await rm(cwd, { recursive: true, force: true });
          }
        },
      ),
      { numRuns: 5 },
    );
  },
);
