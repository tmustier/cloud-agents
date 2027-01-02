/** Several servers of one setup behind one port, each connection to one of them at random: node hosts/node/many.ts <build> <data> <port> <count> */
import { spawn } from "node:child_process";
import { connect, createServer } from "node:net";
import { join } from "node:path";
import { setTimeout as rest } from "node:timers/promises";

const [build = "", data = "", port = "8787", count = "3"] = process.argv.slice(2);

const freePort = () =>
  new Promise<number>((resolve) => {
    const probe = createServer().listen(0, "127.0.0.1", () => {
      const { port: free } = probe.address() as { port: number };
      probe.close(() => resolve(free));
    });
  });
const listens = async (at: number) => {
  for (;;) {
    const isUp = await new Promise<boolean>((resolve) => {
      const probe = connect(at, "127.0.0.1", () => (probe.destroy(), resolve(true))).once("error", () => resolve(false));
    });
    if (isUp) {
      return;
    }
    await rest(20);
  }
};

const ports: Array<number> = [];
for (let one = 0; one < Number(count); one++) {
  const at = await freePort();
  // It ends when this one does, as its input then closes.
  spawn(process.execPath, [join(import.meta.dirname, "start.ts"), build, join(data, String(one)), String(at)], {
    env: { ...process.env, HOST_ENDS_WITH_INPUT: "1" },
    stdio: ["pipe", "inherit", "inherit"],
  });
  ports.push(at);
}
await Promise.all(ports.map(listens));
createServer((from) => {
  const to = connect(ports[Math.floor(Math.random() * ports.length)] ?? 0, "127.0.0.1");
  from.pipe(to).pipe(from);
  from.once("error", () => to.destroy());
  to.once("error", () => from.destroy());
}).listen(Number(port), "127.0.0.1", () => console.log(`Listening on ${port}, as ${ports.join(", ")}`));
