import type { JsonObject as Row } from "@earendil-works/pi-durable";
import { isJsonObject as row } from "../../src/parse.ts";
import type { Example } from "./layout-cases.ts";

const rows = (list: unknown): Array<Row> => (Array.isArray(list) ? list.filter(row) : []);

export const lists = new Map([
  ["/", { rows: ".list a[data-agent]", empty: /no threads/i }],
  ["/scheduled", { rows: ".day .slot-head", empty: /nothing scheduled/i }],
  ["/focus", { rows: ".focus-card", empty: /all clear/i }],
  ["/cost", { rows: ".used th[scope=row] > a", empty: /\$0\.00/ }],
  ["/settings/models", { rows: ".used th[scope=row] > a", empty: /\b0 tokens\b/ }],
  ["/archive", { rows: ".archived-link", empty: /nothing is archived/i }],
  ["/a/works/agents", { rows: ".started-row", empty: /none at the moment/i }],
  ["/a/works/changes", { rows: ".files details.file", empty: /no files/i }],
  [
    "/settings",
    { rows: ".settings [data-part=projects] .item:not([data-add])", empty: /starting a thread/i },
  ],
]);

function list(reply: Row, { screen, answers, letters }: Example, names: Array<string>) {
  const agents = rows(reply["agents"]);
  if (answers === "empty" || answers === "one") {
    const selected =
      screen.path === "/archive" ? "gone" : screen.path === "/scheduled" ? "daily" : "asks";
    const work = screen.path.startsWith("/a/works/");
    reply["agents"] = agents.filter(
      ({ id }) =>
        (work && id === "works") || (answers === "one" && id === (work ? "child" : selected)),
    );
    if (screen.path === "/scheduled") {
      for (const agent of agents) {
        agent["schedules"] = rows(agent["schedules"]).slice(0, 1);
      }
    }
    reply["approvals"] = [];
    return;
  }
  const word = names[0] ?? "";
  for (const [at, agent] of agents.entries()) {
    const { id, project } = agent;
    agent["name"] =
      id === "gone" || id === "merged" || id === "asks" ? word : (names[at % names.length] ?? word);
    if (at % 2 === 0) {
      agent["activity"] = `${word} ${names[2] ?? word}`;
    } else {
      delete agent["activity"];
    }
    if (row(project)) {
      project["name"] = `${String(project["id"])} ${word}`;
    }
    for (const schedule of rows(agent["schedules"])) {
      schedule["name"] = word;
    }
    if (id === "choice") {
      agent["replies"] = names.filter(Boolean);
    }
    if (id === "asks") {
      const options = names.slice(0, 5).map((label, index) => ({
        label,
        about: `${word} ${index}`,
        against: names[1] ?? word,
        effect: names[2] ?? word,
      }));
      agent["asks"] = [
        {
          id: "pull",
          question: `Would you like ${word} for the next trip?`.slice(0, 200),
          why: names[2] ?? word,
          options,
          pick: word,
        },
      ];
    }
    if (id === "merged") {
      agent["usageCost"] = 12_345_678.91;
    }
    if (id === "notes") {
      agent["name"] = "";
    }
    if (id === "secret") {
      for (const ask of rows(agent["asks"])) {
        if (row(ask["secret"])) {
          ask["secret"]["name"] = "API_" + "KEY_".repeat(Math.floor(letters / 4));
        }
      }
    }
  }
  for (const approval of rows(reply["approvals"])) {
    if (row(approval["arguments"])) {
      Object.assign(approval["arguments"], {
        subject: word,
        to: [`${word.slice(0, 60)}@example.com`],
      });
    }
  }
}

function fill(path: string, value: unknown, one: Example) {
  const { answers, letters } = one;
  const word = "unbroken".repeat(Math.ceil(letters / 8)).slice(0, letters);
  const names = [
    word,
    "🌦️👩🏿‍🚀🫶🏾".repeat(7),
    "A trip to the far side of the world. ".repeat(6).trim(),
    "الطريق إلى البحر ".repeat(5).trim(),
    "长途旅行计划".repeat(10),
    "ทดสอบข้อความภาษาไทย".repeat(4),
    "Zoe\u0308",
  ];
  const count = answers === "empty" ? 0 : answers === "one" ? 1 : undefined;
  if (Array.isArray(value)) {
    const items: ReadonlyArray<unknown> = value;
    if (count !== undefined) {
      return items.slice(0, count);
    }
    if (path === "profiles") {
      return [{ name: word }];
    }
    for (const [index, item] of rows(value).entries()) {
      if (path === "secrets") {
        item["name"] = `KEY_${word.toUpperCase()}_${index}`;
      }
      if (path === "links") {
        item["title"] = names[index % names.length] ?? word;
      }
      if (path === "connectors") {
        item["description"] = word;
      }
      if (path === "runners") {
        item["name"] = names[index % names.length] ?? word;
      }
    }
    return items;
  }
  if (!row(value)) {
    return value;
  }
  if (path === "list") {
    list(value, one, names);
  }
  if (path === "projects") {
    value["projects"] = rows(value["projects"])
      .slice(0, count)
      .map((project) => ({ ...project, name: `${String(project["id"])} ${word}` }));
  }
  if (path.endsWith("/changes")) {
    if (count === 0) {
      return { state: "none", sent: [] };
    }
    for (const repo of rows(value["repos"])) {
      repo["branch"] = word;
      repo["files"] = rows(repo["files"])
        .slice(0, count)
        .map((file, index) => ({
          ...file,
          path: `src/${word}${index}.ts`,
          additions: 123_456,
          deletions: 456_789,
        }));
    }
    for (const file of rows(value["sent"])) {
      file["name"] = word + String(file["name"]);
    }
  }
  if (path === "workspace") {
    for (const member of rows(value["members"])) {
      member["displayName"] = word;
    }
  }
  if (path === "details") {
    if (count === 0) {
      return { addresses: [] };
    }
    delete value["phone"];
    for (const address of rows(value["addresses"])) {
      address["name"] = word;
    }
  }
  if (path === "how-you-decide") {
    if (count === 0) {
      return { text: "", weekly: true };
    }
    value["text"] = `- **${word}.** "${word}"`;
  }
  if (path === "models") {
    for (const option of rows(value["models"])) {
      option["name"] = word;
    }
  }
  if (path === "limits" && row(value["plans"])) {
    for (const plan of Object.values(value["plans"])) {
      if (row(plan)) {
        for (const period of rows(plan["windows"])) {
          period["used"] = 0;
        }
      }
    }
  }
  if (count !== undefined) {
    const forOne = (of: unknown) =>
      rows(of)
        .slice(0, count)
        .map((entry) => ({ ...entry, agentId: "asks", cost: 1e-6 }));
    if (path === "usage-report") {
      return { ...value, rows: forOne(value["rows"]) };
    }
    if (path === "bills") {
      return {
        month: value["month"],
        months: value["months"],
        days: value["days"],
        plans: [],
        keys: [],
        e2b: forOne(value["e2b"]),
      };
    }
  }
  if (path === "usage-report" || path === "bills" || path.endsWith("/usage")) {
    const costs = row(value["cloudflare"])
      ? value["cloudflare"]["rows"]
      : (value["rows"] ?? value["models"]);
    for (const [at, entry] of rows(costs).entries()) {
      if (at === 0) {
        entry["cost"] = 12_345_678.91;
        if (answers === "varied" && (path === "usage-report" || path === "bills")) {
          entry["agentId"] = "0aceba11-1ba4-4e71-9944-edb3732bee51";
        }
      }
      if (at === 1) {
        entry["cost"] = 1e-6;
      }
    }
    for (const tool of rows(value["tools"])) {
      tool["name"] = word + String(tool["name"]);
    }
  }
  return value;
}

/** The same question the page asks the preview, with different data, or a failure instead. */
export async function answer(
  path: string,
  read: () => Promise<Response>,
  one: Example,
): Promise<Response> {
  const { answers, screen } = one;
  if (answers === "signed-out" && path === "whoami") {
    return new Response(null, { status: 401 });
  }
  const failure =
    screen.path === "/"
      ? "list"
      : screen.path === "/cost"
        ? "bills"
        : screen.path === "/settings/models"
          ? "usage-report"
          : screen.path === "/settings"
            ? "secrets"
            : "agents/works/changes";
  if (path === failure) {
    if (answers === "timeout") {
      throw new DOMException("Timed out", "TimeoutError");
    }
    if (answers === "offline") {
      throw new TypeError("Failed to fetch");
    }
    if (answers === "denied") {
      return Response.json({ error: "Access denied" }, { status: 403 });
    }
    if (answers === "broken") {
      return new Response("Unavailable", { status: 502 });
    }
    if (answers === "refused") {
      return Response.json({ error: `Cannot read ${"resource-".repeat(18)}now.` }, { status: 503 });
    }
  }
  if (answers === "varied" && (path === "files/forecast-bars" || path === "files/forecast-line")) {
    const [width, height] = path.endsWith("bars") ? [80, 1600] : [1600, 80];
    return new Response(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="#56aaa8"/></svg>`,
      { headers: { "Content-Type": "image/svg+xml" } },
    );
  }
  const result = await read();
  if (
    !["empty", "one", "varied"].includes(answers) ||
    !result.ok ||
    !result.headers.get("content-type")?.includes("application/json")
  ) {
    return result;
  }
  return Response.json(fill(path, await result.json(), one));
}
