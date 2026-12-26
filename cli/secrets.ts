import { execSync } from "node:child_process";
import { createInterface } from "node:readline";
import { Writable } from "node:stream";

/** A secret's value from a command, a pipe or a hidden prompt, never an argument; undefined for none given. */
export async function readSecretValue(
  name: string,
  command: string | undefined,
): Promise<string | undefined> {
  const text =
    command !== undefined
      ? execSync(command, { encoding: "utf8", stdio: ["inherit", "pipe", "inherit"] })
      : process.stdin.isTTY
        ? await askHidden(`Value of ${name} (not shown; leave empty to keep the one it has): `)
        : await readAll(process.stdin);
  const value = text.replace(/[\r\n]+$/, "");
  return value === "" ? undefined : value;
}

/**
 * A card as the API takes it: asked for a line at a time, or JSON with number, expiry, code and name from a command or
 * a pipe. Undefined for none given.
 */
export async function readCard(
  name: string,
  command: string | undefined,
): Promise<string | undefined> {
  if (command !== undefined || !process.stdin.isTTY) {
    return readSecretValue(name, command);
  }
  const number = await askHidden(
    `Card number of ${name} (not shown; leave empty to keep the card it has): `,
  );
  if (number.trim() === "") {
    return undefined;
  }
  const expiry = await askHidden("Expiry, as MM/YY (not shown): ");
  const code = await askHidden("Security code (not shown): ");
  const holder = await askHidden("Name on the card (not shown): ");
  return JSON.stringify({ number, expiry, code, name: holder });
}

async function readAll(input: NodeJS.ReadableStream): Promise<string> {
  const chunks = new Array<string>();
  for await (const chunk of input.setEncoding("utf8")) {
    chunks.push(String(chunk));
  }
  return chunks.join("");
}

function askHidden(question: string): Promise<string> {
  process.stderr.write(question);
  const silent = new Writable({ write: (_chunk, _encoding, done) => done() });
  const lines = createInterface({ input: process.stdin, output: silent, terminal: true });
  return new Promise((resolve, reject) => {
    lines.on("SIGINT", () => {
      lines.close();
      reject(new Error("cancelled"));
    });
    lines.question("", (answer) => {
      lines.close();
      process.stderr.write("\n");
      resolve(answer);
    });
  });
}
