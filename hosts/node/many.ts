/** Several servers of one setup behind one port, each connection to one of them at random: node hosts/node/many.ts <build> <data> <port> <count> */
import { spawn } from "node:child_process";
import { connect, createServer } from "node:net";
import { join } from "node:path";

const [build = "", data = "", port = "8787", count = "3"] = process.argv.slice(2);

const ports: Array<number> = [];
for (let one = 0; one < Number(count); one++) {
  // It ends when this one does, as its input then closes.
  const server = spawn(process.execPath, [join(import.meta.dirname, "start.ts"), build, join(data, String(one)), "0"], {
    env: { ...process.env, HOST_ENDS_WITH_INPUT: "1", ...(ports[0] !== undefined && { HOST_OUTSIDE: `http://127.0.0.1:${ports[0]}` }) },
    stdio: ["pipe", "pipe", "inherit"],
  });
  ports.push(
    await new Promise<number>((resolve) => {
      server.stdout.on("data", (said: Buffer) => {
        process.stdout.write(said);
        const port = /Listening on (\d+)/.exec(String(said))?.[1];
        if (port !== undefined) {
          resolve(Number(port));
        }
      });
    }),
  );
}
createServer((from) => {
  const to = connect(ports[Math.floor(Math.random() * ports.length)] ?? 0, "127.0.0.1");
  // Otherwise a small write waits up to 40 ms for the one before it to be acknowledged.
  from.setNoDelay(true);
  to.setNoDelay(true);
  from.pipe(to).pipe(from);
  from.once("error", () => to.destroy());
  to.once("error", () => from.destroy());
}).listen(Number(port), "127.0.0.1", () => console.log(`Listening on ${port}, as ${ports.join(", ")}`));
