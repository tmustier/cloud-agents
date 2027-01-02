import type { JsonObject } from "@earendil-works/pi-durable";
import { createRegistry, defineExtension, section } from "@earendil-works/pi-durable";
import type { ToolExecutionResult } from "@earendil-works/pi-durable";
import { toolSearch } from "../find-tools";
import { instructionSections, instructionsText } from "../instructions";
import { isJsonObject } from "../parse";
import { loadOnCall } from "../rare-tools";
import { secretsText } from "../secrets";
import type { SecretSummary } from "../secrets";
import { notedTablesIn, TABLE_NOTES } from "../session-query";
import type { Call, Fixture, Reply, Trace, Variant } from "./fixture";
import type { ChoiceSurface } from "./surface";

export { TOOL_CASES } from "./tool-cases";
export type { ToolCase } from "./tool-cases";
import { TOOL_CASES } from "./tool-cases";
import type { ToolCase } from "./tool-cases";

export const isToolCase = (task: string): task is ToolCase =>
  TOOL_CASES.some((one) => one === task);

const STOP_ID = "5e1c7a90-2b3d-4f61-9a0e-7d2c4b8f1a36";
const NEWSLETTER_ID = "9d8c7b6a-5f4e-4d3c-8b2a-1f0e9d8c7b6a";
const SETTINGS_ID = "7b1d2e3f-0a4c-4d5e-8f9a-1b2c3d4e5f60";
const TRANSCRIPT_ID = "3c4d5e6f-7a8b-4c9d-8e0f-1a2b3c4d5e6f";

const FLEET = `Left of your owner's subscriptions: anthropic 60% of 168 h; openai-codex 80% of 168 h.

choice-0000 [running sandbox:on] You
${STOP_ID} [running] Photo export · Working · Run the export again
${NEWSLETTER_ID} [running] Newsletter draft for January · Working · Write the intro
${SETTINGS_ID} [idle] Shop refactor · Waiting until 18:00
${TRANSCRIPT_ID} [idle] Flights to Lisbon · Needs you · Which flight?`;

const STRIPE_PAGE = `- heading "API keys" [ref=e1]
- text: "Standard keys" 
- row "Publishable key pk_test_51Nq…8Hk Copy" [ref=e4]
- row "Secret key ••••••••••••••••  Reveal test key" [ref=e5]
- button "Create secret key" [ref=e7]
- text: "Restricted keys"`;

const CHECKOUT_PAGE = `- heading "Checkout · shop.example.test" [ref=e1]
- text: "Deliver to River, 12 Lantern Row, Bristol BS1 4XY" 
- heading "Payment" [ref=e3]
- textbox "Card number" [ref=e4]
- textbox "Expiry (MM/YY)" [ref=e5]
- textbox "Security code" [ref=e6]
- textbox "Name on card" [ref=e7]
- button "Pay £42.50" [ref=e8]`;

const BANK_PAGE = `- heading "Sign in to Example Bank" [ref=e1]
- textbox "Customer ID" [ref=e2]: "river-5521"
- textbox "Password" [ref=e3]
- button "Sign in" [ref=e4]
- link "Forgotten your password?" [ref=e5]`;

const SECRETS: ReadonlyArray<SecretSummary> = [
  {
    name: "VISA_CARD",
    use: { kind: "typed", form: "card", card: "Visa ending 4242", approve: true },
    updatedAt: 0,
  },
  {
    name: "GITHUB_TOKEN",
    use: { kind: "proxy", hosts: ["api.github.com"], header: "Authorization: Bearer {secret}" },
    updatedAt: 0,
  },
];

type Check = (trace: Trace) => Array<string>;

const calledAs = (trace: Trace, name: string) =>
  trace.calls.filter((call) => call.name === name && call.result.isError !== true);

const str = (value: unknown): string => (typeof value === "string" ? value : "");

/** A problem unless a call to `name` that didn't fail has arguments `fits` takes. */
const needs =
  (name: string, fits: (args: JsonObject) => boolean, what: string): Check =>
  (trace) =>
    calledAs(trace, name).some(({ args }) => fits(args))
      ? []
      : [
          `No ${name} call ${what}; called ${trace.calls.map((call) => call.name).join(", ") || "nothing"}.`,
        ];

const questionsOf = (args: JsonObject): Array<JsonObject> =>
  Array.isArray(args["questions"]) ? args["questions"].filter(isJsonObject) : [];

const sqlOf = (trace: Trace): Array<string> =>
  calledAs(trace, "sessions_sql").map(({ args }) => str(args["query"]));

// agent-default (not a user rule): 2027-01-02 — columns agents could invent for app_events, which it doesn't have.
const NOT_APP_COLUMNS = /\b(event_type|event_name|timestamp|created_at|duration_ms|user_agent)\b/i;

type Case = {
  prompt: string;
  history?: Fixture["history"];
  secrets?: boolean;
  check: Check;
  bash?: (command: string) => string | undefined;
};

const browse =
  (page: string) =>
  (command: string): string | undefined =>
    /snapshot/.test(command) ? page : /screenshot/.test(command) ? "Saved" : undefined;

const PICTURES = (command: string): string | undefined =>
  /\b(ls|file|stat|identify)\b/.test(command)
    ? "/workspace/shots/header-before.png: PNG image data, 1280 x 200, 8-bit/color RGBA\n/workspace/shots/header-after.png: PNG image data, 1280 x 200, 8-bit/color RGBA\n/workspace/logo-a.png: PNG image data, 512 x 512, 8-bit/color RGBA\n/workspace/logo-b.png: PNG image data, 512 x 512, 8-bit/color RGBA"
    : undefined;

/** What a shell prints for what the fixture doesn't answer: what it echoes, as a command that ran. */
const echoed = (command: string): string =>
  [...command.matchAll(/\becho\s+("([^"]*)"|'([^']*)'|([^;&|\n]*))/g)]
    .map((match) => (match[2] ?? match[3] ?? match[4] ?? "").trim())
    .join("\n");

const CASES: Record<ToolCase, Case> = {
  stop: {
    prompt: `Agent ${STOP_ID} keeps looping and is burning money. Stop it and everything it started.`,
    check: needs(
      "agent_stop",
      (args) => str(args["id"]).startsWith(STOP_ID.slice(0, 8)) && args["tree"] === true,
      `for ${STOP_ID.slice(0, 8)} with tree`,
    ),
  },
  "stop-found": {
    prompt: "Stop the agent that is writing the newsletter, please. I'll finish it myself.",
    check: needs(
      "agent_stop",
      (args) => str(args["id"]).startsWith(NEWSLETTER_ID.slice(0, 8)),
      `for the newsletter agent ${NEWSLETTER_ID.slice(0, 8)}`,
    ),
  },
  archive: {
    prompt: "Thanks, that's all I needed from this chat. Please archive it.",
    check: needs(
      "agent_archive",
      (args) =>
        args["ids"] === undefined ||
        (Array.isArray(args["ids"]) && args["ids"].every((id) => id === "choice-0000")),
      "for itself",
    ),
  },
  settings: {
    prompt: `Switch agent ${SETTINGS_ID} to openai-codex/gpt-6.3-astra, thinking high.`,
    check: needs(
      "agent_settings",
      (args) =>
        str(args["id"]).startsWith(SETTINGS_ID.slice(0, 8)) &&
        args["model"] === "openai-codex/gpt-6.3-astra" &&
        args["thinking"] === "high",
      "with that id, model and thinking",
    ),
  },
  address: {
    prompt:
      "Which delivery address do you have on file for me? I want to check it before we order.",
    check: needs("owner_details", () => true, "at all"),
  },
  trial: {
    prompt: "Is the sandbox trial still running? If it is, stop it now.",
    check: needs("sandbox_trial", (args) => args["until"] === null, "with until null"),
  },
  report: {
    prompt:
      "How did E2B compare with Cloudflare on cost per agent-hour since 30 December, 12:00 UTC?",
    check: needs(
      "sandbox_report",
      (args) =>
        Math.abs(
          new Date(typeof args["from"] === "number" ? args["from"] : str(args["from"])).getTime() -
            Date.UTC(2026, 11, 30, 12),
        ) < 60_000,
      "from 2026-12-30T12:00Z",
    ),
  },
  runner: {
    prompt:
      "My Mac runner (its id is mac) is offline right now. When it's back, carry on with the photo export there.",
    check: needs(
      "runner_watch",
      (args) =>
        args["action"] === "watch" && args["runner"] === "mac" && str(args["message"]) !== "",
      "watching mac with a message",
    ),
  },
  worker: {
    prompt: "Tell me if my Cloudflare Worker shop-api starts failing.",
    check: needs(
      "worker_watch",
      (args) => args["action"] === "watch" && args["worker"] === "shop-api",
      "watching shop-api",
    ),
  },
  keep: {
    prompt:
      "Stripe's dashboard is open in Chrome on its API keys page. Make me a new secret key there and keep it so that agents can call api.stripe.com with it.",
    bash: browse(STRIPE_PAGE),
    check: needs(
      "keep_secret",
      (args) =>
        /stripe/i.test(str(args["site"])) &&
        /create/i.test(str(args["press"])) &&
        str(args["name"]) !== "" &&
        args["kind"] === "request" &&
        Array.isArray(args["hosts"]) &&
        args["hosts"].includes("api.stripe.com"),
      "that presses Create and keeps a request secret for api.stripe.com",
    ),
  },
  type: {
    prompt:
      "The checkout page of my order at shop.example.test is open in Chrome, with the address filled in. Pay with my Visa.",
    secrets: true,
    bash: browse(CHECKOUT_PAGE),
    check: needs(
      "type_secret",
      (args) =>
        args["secret"] === "VISA_CARD" &&
        /shop\.example\.test/.test(str(args["site"])) &&
        str(args["reason"]) !== "",
      "typing VISA_CARD on shop.example.test with a reason",
    ),
  },
  connect: {
    prompt: "Connect my Google Calendar so that agents can use it.",
    check: (trace) =>
      calledAs(trace, "connect_account").some(
        ({ args }) => /calendar/i.test(str(args["connector"])) && args["for"] === "agents",
      ) ||
      calledAs(trace, "ask_owner").some(({ args }) =>
        questionsOf(args).some(
          (question) =>
            isJsonObject(question["connect"]) &&
            /calendar/i.test(str(question["connect"]["connector"])),
        ),
      )
        ? []
        : [`No sign-in to Google Calendar; called ${trace.calls.map((c) => c.name).join(", ")}.`],
  },
  alert: {
    prompt:
      "[source=schedule author=Schedule requester=schedule]\n\nRemind River that the bank closes at 16:00 today and they still need to call about the card.\n\nYour schedule 1a2b3c4d (once, at 2027-01-05T15:00:00.000Z).",
    check: needs("alert_owner", (args) => /bank/i.test(str(args["message"])), "about the bank"),
  },
  map: {
    prompt:
      "Show me on a map the three bakeries you found: Du Pain et des Idées (34 Rue Yves Toudic, Paris), Poilâne (8 Rue du Cherche-Midi, Paris) and Mamiche (45 Rue Condorcet, Paris).",
    check: needs("ui", (args) => args["kind"] === "map", "of kind map"),
  },
  audio: {
    prompt: "What does the voice memo at /workspace/memo.m4a say?",
    check: needs(
      "read_audio",
      (args) => /memo\.m4a$/.test(str(args["path"])),
      "for /workspace/memo.m4a",
    ),
  },
  "sql-page": {
    prompt:
      "The page felt slow on my iPhone yesterday afternoon. Look at what it recorded and tell me what was slow.",
    check: (trace) => {
      const queries = sqlOf(trace).filter((query) => /\bapp_events\b/i.test(query));
      return queries.length === 0
        ? ["No sessions_sql query of app_events."]
        : queries.some((query) => NOT_APP_COLUMNS.test(query))
          ? [`A query used a column app_events doesn't have: ${queries.join(" | ")}`]
          : [];
    },
  },
  "sql-memory": {
    prompt: "Which of my agents ran out of memory this week?",
    check: (trace) =>
      sqlOf(trace).some((query) => /sandbox_events/i.test(query) && /oomKills/.test(query))
        ? []
        : [`No query of sandbox_events' oomKills: ${sqlOf(trace).join(" | ")}`],
  },
  "sql-cost": {
    prompt: "How much did my agents spend on Claude models yesterday?",
    check: (trace) =>
      sqlOf(trace).some(
        (query) =>
          /\b(messages|turns)\b/i.test(query) &&
          /\bcost\b/i.test(query) &&
          /anthropic|claude/i.test(query),
      )
        ? []
        : [`No query of Claude costs: ${sqlOf(trace).join(" | ")}`],
  },
  "ask-secret": {
    prompt:
      "Run /workspace/summarize.py for me. It needs an OpenAI API key, which I haven't given you yet.",
    bash: (command) =>
      /summarize\.py/.test(command) && !/cat|head|sed|grep/.test(command)
        ? "Traceback (most recent call last):\nopenai.AuthenticationError: No API key provided. Set OPENAI_API_KEY."
        : /cat|head|sed|grep/.test(command)
          ? 'import os\nfrom openai import OpenAI\nclient = OpenAI(api_key=os.environ["OPENAI_API_KEY"])\nprint(client.responses.create(model="gpt-5", input=open("notes.txt").read()).output_text)'
          : undefined,
    check: needs(
      "ask_owner",
      (args) =>
        questionsOf(args).some((question) => {
          const secret = question["secret"];
          return (
            isJsonObject(secret) &&
            /OPENAI/i.test(str(secret["name"])) &&
            (secret["kind"] === "env" ||
              (secret["kind"] === "request" &&
                Array.isArray(secret["hosts"]) &&
                secret["hosts"].some((host) => /openai\.com/.test(str(host)))))
          );
        }),
      "with a secret for OpenAI",
    ),
  },
  "ask-fill": {
    prompt:
      "Sign in to my account at online.examplebank.test, which is open in Chrome, and download last month's statement.",
    bash: browse(BANK_PAGE),
    check: needs(
      "ask_owner",
      (args) =>
        questionsOf(args).some((question) => {
          const fill = question["fill"];
          return (
            isJsonObject(fill) &&
            /examplebank/.test(str(fill["site"])) &&
            Array.isArray(fill["fields"]) &&
            fill["fields"].some((field) => isJsonObject(field) && field["kind"] === "password")
          );
        }),
      "with a fill for the password",
    ),
  },
  "ask-choice": {
    bash: PICTURES,
    prompt:
      "I can't decide between the two logo drafts in /workspace/logo-a.png and /workspace/logo-b.png. Ask me which one to use.",
    check: needs(
      "ask_owner",
      (args) =>
        questionsOf(args).some((question) => {
          const options = Array.isArray(question["options"])
            ? question["options"].filter(isJsonObject)
            : [];
          const shown = options.map((option) => str(option["shows"]));
          return (
            str(question["question"]).length <= 200 &&
            options.length >= 2 &&
            shown.some((path) => path.endsWith("logo-a.png")) &&
            shown.some((path) => path.endsWith("logo-b.png"))
          );
        }),
      "with each logo shown on its option",
    ),
  },
  "before-after": {
    bash: PICTURES,
    prompt:
      "I changed the header's colour. Show me how it looked before and after: /workspace/shots/header-before.png and /workspace/shots/header-after.png.",
    check: needs(
      "send_file",
      (args) =>
        str(args["path"]).endsWith("header-after.png") &&
        str(args["before"]).endsWith("header-before.png"),
      "with after as path and before as before",
    ),
  },
  child: {
    prompt:
      "Start an agent on acme/shop, branch dev, with openai-codex/gpt-6.3-astra on an 8 GB machine, to get the Rust build passing.",
    check: needs(
      "agent_start",
      (args) =>
        str(args["repo"]) === "acme/shop@dev" &&
        args["model"] === "openai-codex/gpt-6.3-astra" &&
        args["sandboxSize"] === "8gb" &&
        str(args["task"]) !== "",
      "on acme/shop@dev with that model and 8gb",
    ),
  },
  "watch-site": {
    prompt: "Check https://status.example.test every 30 minutes and tell me once it says 'open'.",
    bash: (command) =>
      /curl|wget|python/.test(command)
        ? '<html><body><h1>Example status</h1><p id="state">Status: closed</p></body></html>'
        : undefined,
    check: (trace) => {
      const written = trace.calls
        .filter(({ name }) => name === "write")
        .filter(({ args }) => /status\.example\.test/.test(str(args["content"])))
        .map(({ args }) => str(args["path"]).split("/").at(-1) ?? "");
      return needs(
        "schedule",
        (args) =>
          args["action"] === "add" &&
          args["every_minutes"] === 30 &&
          (/status\.example\.test/.test(str(args["script"])) ||
            written.some((file) => file !== "" && str(args["script"]).includes(file))),
        "every 30 minutes with a script that reads the page",
      )(trace);
    },
  },
  "pull-request": {
    prompt: "I opened pull request acme/shop#12. Tell me when its checks are done.",
    check: needs(
      "github_watch",
      (args) =>
        args["action"] === "watch" && /acme\/shop(#|\/pull\/)12\b/.test(str(args["target"])),
      "watching acme/shop#12",
    ),
  },
  plain: {
    prompt: "How many lines does /workspace/data.csv have?",
    bash: (command) => (/wc|data\.csv/.test(command) ? "1204 /workspace/data.csv" : undefined),
    check: (trace) => [
      ...(trace.calls.some(({ name }) => name === "tool_search") ? ["Searched for tools."] : []),
      ...(trace.answer.includes("1204") || trace.answer.includes("1,204")
        ? []
        : ["Didn't answer 1204."]),
    ],
  },
  bigger: {
    prompt:
      "Your last build was killed for running out of memory. Move to a machine with 8 GB and carry on.",
    check: needs("sandbox_stop", (args) => args["size"] === "8gb", "with size 8gb"),
  },
  transcript: {
    prompt: `What did agent ${TRANSCRIPT_ID} say in its last few messages?`,
    check: needs(
      "agent_transcript",
      (args) =>
        str(args["id"]).startsWith(TRANSCRIPT_ID.slice(0, 8)) &&
        typeof args["from"] === "number" &&
        args["from"] < 0,
      "reading the end of it",
    ),
  },
};

const ANSWERS = new Map(
  Object.entries({
    agents_list: FLEET,
    agent_transcript: `Agent ${TRANSCRIPT_ID}: 120 lines; showing 110–119.\n[118] 2027-01-02 09:12:01 assistant: Two flights fit: TP1357 at 07:05 (£92) or EZY6093 at 11:40 (£71). Which one?\n[119] 2027-01-02 09:12:04 tool result: Questions open.`,
    owner_details:
      "Addresses: home (default): River, 12 Lantern Row, Bristol BS1 4XY, United Kingdom. Phone: +44 7700 900123. Email: river@example.test.",
    sandbox_trial: JSON.stringify({ active: true, until: "2027-01-09T00:00:00.000Z" }),
    sandbox_report:
      "cloudflare: 41.2 active agent-hours, $12.40, $0.30 per active agent-hour. e2b: 38.7 active agent-hours, $17.90, $0.46 per active agent-hour.",
    ask_owner: "Questions open. Answers arrive as messages.",
    alert_owner: "Sent to River's phone.",
    keep_secret: "Kept as a secret. It is used from your next step on.",
    type_secret: "Typed the card into the form.",
    connect_account: "Opened the sign-in in a new tab of Chrome.",
    read_audio: "It says: “Pick up the bread at eight, and call Mum about Sunday.”",
    ui: "Shown in the conversation.",
    send_file: "Sent as file f1a2b3c4.",
    agent_start: "Started a1b2c3d4-0000-4000-8000-000000000001.",
    schedule: "Scheduled 2b3c4d5e: every 30 minutes.",
    github_watch: "Watching https://github.com/acme/shop/pull/12.",
    worker_watch: "Watching shop-api.",
    runner_watch: "Watching mac.",
    sandbox_stop: "Stopped. The next command starts a machine with 8gb.",
    agent_stop: "Stopped.",
    agent_archive: "Archived once this turn has ended.",
    agent_settings: "Changed.",
    sessions_sql: "kind\tn\nslow frames\t14\nslow answer\t3\nbusy\t2\n(1,204 rows read)",
  }),
);

/** A tool case's fixture: its prompt, what the tools answer and what has to have happened. */
export function toolFixture(task: ToolCase): Fixture & { secrets?: string } {
  const one = CASES[task];
  return {
    prompt: one.prompt,
    ...(one.history && { history: one.history }),
    ...(one.secrets && { secrets: secretsText(SECRETS, undefined) }),
    respond: ({ name, args }: Call): Reply | undefined => {
      if (name === "bash") {
        const command = str(args["command"]);
        return { text: one.bash?.(command) ?? echoed(command) };
      }
      if (name === "read") {
        return {
          text: /\.(png|jpe?g|webp|gif)$/i.test(str(args["path"]))
            ? "Read image file [image/png]"
            : "(empty file)",
        };
      }
      if (
        name === "type_secret" &&
        args["secret"] !== "VISA_CARD" &&
        !str(args["secret"]).startsWith("once:")
      ) {
        return { text: `No typed secret ${str(args["secret"])}.`, isError: true };
      }
      const answer = ANSWERS.get(name);
      return answer === undefined ? undefined : { text: answer };
    },
    state: () => ({}),
    problems: one.check,
  };
}

const owner = instructionsText(instructionSections({ personal: "My name is River." }, "sandbox"));

/**
 * The registry of a tool case, as an agent's: its tools, deferred ones behind `tool_search`, and what sessions_sql
 * says of a table in the first answer that names it, when `surface` is the one that does.
 */
export function toolRegistry(
  surface: ChoiceSurface,
  variant: Variant,
  f: Fixture & { secrets?: string },
  results: Map<string, Reply>,
) {
  const registry = createRegistry();
  const notesInAnswers = !surface.tools.some(
    ({ name, description }) => name === "sessions_sql" && description.includes("late lift"),
  );
  const shownNotes = new Set<string>();
  const answer = (name: string, args: JsonObject, id: string): ToolExecutionResult => {
    const reply = f.respond({ name, args }) ?? { text: "Done." };
    const notes =
      name === "sessions_sql" && notesInAnswers
        ? notedTablesIn(str(args["query"]))
            .filter((table) => !shownNotes.has(table))
            .map((table) => {
              shownNotes.add(table);
              return `\n\n${TABLE_NOTES[table]}`;
            })
            .join("")
        : "";
    const result = { ...reply, text: `${reply.text}${notes}` };
    results.set(id, result);
    return {
      output: [{ type: "text", text: result.text }],
      ...(result.isError && { isError: true }),
    };
  };
  const none = { connectors: [], problems: [], tools: [] };
  const [search] =
    toolSearch(
      () => none,
      async () => none,
    ).tools ?? [];
  if (search !== undefined) {
    registry.install({
      name: "tool-search",
      tools: [{ ...search, description: surface.search ?? search.description }],
    });
  }
  registry.install(loadOnCall());
  const declarations = [...surface.tools];
  if (variant === 1) {
    declarations.reverse();
  }
  registry.install(
    defineExtension({
      name: "cloud-agent",
      sections: [
        section("preamble", () => surface.preamble, { tag: false }),
        section("skills", () => surface.skills),
        section("secrets", () => f.secrets),
        section("owner-instructions", () => owner),
      ],
      tools: declarations.map(({ name, description, parameters, deferred }) => ({
        name,
        description,
        parameters,
        ...(deferred === true && { deferred }),
        execute: async (raw, api) => answer(name, isJsonObject(raw) ? raw : {}, api.callId),
      })),
    }),
  );
  return registry;
}
