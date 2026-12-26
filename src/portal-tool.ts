import type { ToolRegistration } from "@earendil-works/pi-durable";
import { isJsonObject } from "./parse";
import type { Portals } from "./portal-server";
import { parsePortal } from "./portals";

export function portalTool(portals: Portals): ToolRegistration {
  return {
    name: "portal",
    description:
      "Let your owner open a web app from your sandbox in their own browser, live, on a phone or a desktop. Use it when you built or changed something they can see in a browser, and when they ask to see it or for a portal. `open` runs `command` in your working directory, waits until it listens on `port` and gives the address. The platform runs the command again when they open the portal after your sandbox slept, so give the whole command, and don't start the server yourself. It must listen on 0.0.0.0; $PORT has the port and $PUBLIC_URL the address. The app sees requests as http://localhost:<port>. Opening the same port again restarts it. A portal can't be called from another portal, so have the server that serves the page pass on calls to other ports. Only your owner can open the address, after signing in: check the app yourself at http://localhost:<port>. Portals last until you or your owner close them, or until you are stopped or archived.",
    parameters: {
      type: "object",
      required: ["action"],
      properties: {
        action: { type: "string", enum: ["open", "list", "close"] },
        port: { type: "integer", description: "The port the server listens on." },
        command: {
          type: "string",
          description: "For open: bash that starts the server and stays running.",
        },
        title: { type: "string", description: "For open: a short name for your owner." },
        path: {
          type: "string",
          description: "For open: the page to open first, such as /admin. Default /.",
        },
      },
    },
    replay: "safe",
    execute: async (rawArgs) => {
      const args = isJsonObject(rawArgs) ? rawArgs : {};
      if (args["action"] === "open") {
        const portal = parsePortal(args);
        if (typeof portal === "string") {
          return { output: [{ type: "text", text: portal }], isError: true };
        }
        const problem = await portals.open(portal);
        const text =
          problem === undefined
            ? `${portal.title} is open for your owner at ${portals.address(portal.port)}${portal.path}. They also see it above their message box.`
            : [problem.text, problem.log].filter((part) => part !== "").join("\n\n");
        return { output: [{ type: "text", text }], isError: problem !== undefined };
      }
      const isClose = args["action"] === "close";
      const port = typeof args["port"] === "number" ? args["port"] : undefined;
      if (isClose && port === undefined) {
        return {
          output: [{ type: "text", text: "port is required: which portal to close." }],
          isError: true,
        };
      }
      const found = isClose ? await portals.close(port) : portals.list();
      const list = found
        .map((one) => `${one.title}: ${portals.address(one.port)}${one.path} (${one.command})`)
        .join("\n");
      const text = isClose ? `Closed:\n${list || "nothing"}` : list || "No portals.";
      return { output: [{ type: "text", text }] };
    },
  };
}
