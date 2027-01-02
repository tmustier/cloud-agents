// Builds the page and serves it with invented agents, without Cloudflare: node scripts/preview-page.mjs [port] (also uses port + 1 for sign-in)
// PREVIEW_COSTS_MS=8000 makes Cloudflare and GitHub take that long to say what they charged.
// PREVIEW_READABLE=1 keeps the names of functions, for a profile.
// PREVIEW_UNREAD=xai,radius has those providers not say what is left of their subscriptions.
// PREVIEW_ONLY=merged,asks leaves only those agents. PREVIEW_SLOW_MS=800 makes every answer take that long, as on a bad connection. A message, a task or a change to an email with "fail" in it is refused. PREVIEW_ROLE=member shows the settings as someone who is no admin.
// PREVIEW_RECORDS=.wrangler/recorded.jsonl has the page record what happens in it, as Settings can switch on, and keeps each event as a line of that file.
// PREVIEW_SIGN_IN=1 shows the service's page for a sign-in that comes back too, as from Android's home screen.
// PREVIEW_MANY=900 fills the list up to that many agents, of which 34 are at work and change each time it is read, and adds "A long chat", whose every message is answered at length, bit by bit.
// PREVIEW_SAID=8000000 has that many characters said in the threads, from the messages of commits, for how fast Search is with them.
// PREVIEW_IPHONE=1 has Chrome do what only an iPhone does with its keyboard and a finger: test/ui/iphone.js. PREVIEW_IPHONE=misreports also has it say wrong heights of the keyboard once it was turned, as a real one does.
// PREVIEW_APPROVAL=call.json makes the first approval a call of the `tool` with the `arguments` in that file, to look at its card.
// PREVIEW_HEAD=file.html puts that file at the start of the page's head, to try the page with a script or a style of one's own.
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { Readable } from "node:stream";
import { tmpdir } from "node:os";
import { extname, join, normalize } from "node:path";
import process from "node:process";
import { parentPort, workerData } from "node:worker_threads";
import { automaticName } from "../src/agent-name.ts";
import { askView } from "../src/ask-view.ts";
import { APPS, directory, SERVICES } from "../src/connector-directory.ts";
import { partOf } from "../src/downloads.ts";
import { compactTask } from "../clients/pi-roam/shared/task-preview.ts";
import { matching } from "../clients/pi-roam/shared/agent-groups.ts";
import { nodeSql } from "../test/node-sql.ts";
import { SaidIndex, saidIn } from "../src/said.ts";
import { ListChanges } from "../src/list-changes.ts";
import { livePage } from "../src/live-page.ts";
import { MAP_VIEW_TYPE } from "../src/map-view.ts";
import { overduePage, signInPage } from "../src/sign-in-page.ts";
import { sinceAsked } from "../src/since-asked.ts";
import { earlierContextOf } from "../src/earlier-context.ts";
import { DESKTOP_VIEW_TYPE, FILE_VIEW_TYPE } from "../src/work-views.ts";
import { parseTileRequest, tileAnswer } from "../src/tiles.ts";
import { briefly, stepsOfWork } from "./preview-steps.mjs";

const root = join(import.meta.dirname, "..");
const withViews = (asks) =>
  asks.map((one) => ({ ...one, view: askView(one.tool, one.arguments, one.draft) }));
const port = Number(process.argv[2] ?? 4173);
const slowMs = Number(process.env.PREVIEW_SLOW_MS ?? 0);
const costsMs = Number(process.env.PREVIEW_COSTS_MS ?? 0);
const folder = workerData?.folder ?? mkdtempSync(join(tmpdir(), "cloud-agents-page-"));
if (!workerData?.folder) {
  process.on("exit", () => rmSync(folder, { recursive: true, force: true }));
  process.on("SIGTERM", () => process.exit());
  process.on("SIGINT", () => process.exit());
  const readable = process.env.PREVIEW_READABLE === undefined ? [] : ["--minify", "false"];
  execFileSync(
    "npx",
    [
      "vp",
      "build",
      "--outDir",
      folder,
      "--emptyOutDir",
      "--bypass-lock",
      "--logLevel",
      "error",
      ...readable,
    ],
    {
      cwd: root,
      env: { ...process.env, VITEST: "1" },
      stdio: "inherit",
    },
  );
}

if (!workerData?.folder && process.env.PREVIEW_IPHONE !== undefined) {
  const index = join(folder, "index.html");
  const phone = readFileSync(join(root, "test/ui/iphone.js"), "utf8");
  writeFileSync(
    index,
    readFileSync(index, "utf8").replace(
      "<head>",
      () =>
        `<head><script>window.misreportsOnceTurned = ${process.env.PREVIEW_IPHONE === "misreports"};${phone}</script>`,
    ),
  );
}

if (!workerData?.folder && process.env.PREVIEW_HEAD !== undefined) {
  const index = join(folder, "index.html");
  const added = readFileSync(process.env.PREVIEW_HEAD, "utf8");
  writeFileSync(
    index,
    readFileSync(index, "utf8").replace("<head>", () => `<head>${added}`),
  );
}

const buildId = createHash("sha256")
  .update(readFileSync(join(folder, "index.html")))
  .digest("hex");
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const now = Date.now();
const HERE = Intl.DateTimeFormat().resolvedOptions().timeZone;
/** A time of day here, on the day so many days from today. */
const clockAt = (hour, minute = 0, days = 0) => {
  const day = new Date(now);
  return new Date(day.getFullYear(), day.getMonth(), day.getDate() + days, hour, minute).getTime();
};
/** When something that is done every day at that time was done last and is next. */
const everyDay = (hour, minute, result = "quiet") => {
  const isOver = clockAt(hour, minute) <= now;
  return {
    time: {
      at: `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`,
      timeZone: HERE,
    },
    nextAt: clockAt(hour, minute, isOver ? 1 : 0),
    last: { at: clockAt(hour, minute, isOver ? 0 : -1) + MINUTE, result },
    runs: { all: 23, woke: 5 },
  };
};
const APP = "ada/weather-app";
const SITE = "ada/website";
const OTHER_REPOS = ["ada/analytical-engine", "ada/notes", "ada/bernoulli", "ada/flying-machine"];

const PHONE = {
  number: "+442079460123",
  international: "+44 20 7946 0123",
  code: "+44",
  withoutCode: "2079460123",
  national: "020 7946 0123",
  country: { code: "GB", name: "United Kingdom" },
};

let projects = [
  { id: "p-app", name: "weather-app", repo: APP },
  { id: "p-site", name: "website", repo: SITE, sharing: "view" },
  { id: "p-trip", name: "Australia 2026" },
];
const inProject = (id) => {
  const found = projects.find((project) => project.id === id);
  return found === undefined ? undefined : { id: found.id, name: found.name };
};
const projectOfRepo = (repo) => inProject(projects.find((project) => project.repo === repo)?.id);

const PULL = `https://github.com/${APP}/pull/41`;
const MORNING = {
  id: "s1",
  message: "Look for new sign-ups and sum them up.",
  ...everyDay(8, 0, "woke"),
  time: { at: "08:00", timeZone: HERE, days: [1, 2, 3, 4, 5] },
};

const PREVIEW_MODELS = [
  "anthropic/claude-opus-5-6",
  "anthropic/claude-opus-5-6",
  "anthropic/claude-opus-5-6",
  "anthropic/claude-opus-5-6",
  "antigravity/gemini-4-neon",
  "antigravity/gemini-4-neon",
  "anthropic/claude-sonnet-5-6",
  "openai-codex/gpt-6.3-astra",
  "anthropic/claude-haiku-5-5",
];
const MODELS_OF_SCRIPTED_CHECKS = new Set([
  "anthropic/claude-sonnet-5-6",
  "anthropic/claude-haiku-5-5",
]);
let previewModelIndex = 0;

function agent(id, name, ago, more = {}) {
  const model =
    more.parentId === undefined
      ? PREVIEW_MODELS[previewModelIndex++ % PREVIEW_MODELS.length]
      : "anthropic/claude-opus-5-6";
  return {
    id,
    owner: "ada",
    requester: "ada",
    name,
    task: `${name}, please.`,
    model,
    ...(more.parentId === undefined &&
      !MODELS_OF_SCRIPTED_CHECKS.has(model) && { startedIn: "page" }),
    createdAt: now - ago - HOUR,
    updatedAt: now - ago,
    status: "idle",
    sandbox: false,
    pendingApprovals: 0,
    usageInput: 210_000,
    usageOutput: 9000,
    usageCost: 1.27,
    ...(more.owner === undefined &&
      more.repo !== undefined && { project: projectOfRepo(more.repo) }),
    ...more,
  };
}

const FORECAST = {
  id: "forecast-page",
  name: "forecast.html",
  contentType: "text/html; charset=utf-8",
  size: 900,
};
const drawn = (id, name) => ({ id, name, contentType: "image/svg+xml", size: 900 });

const TOWNS =
  "Lisbon Porto Bergen Oslo Kraków Trieste Marseille Galway Cardiff Leiden Ghent Tartu Split Cádiz".split(
    " ",
  );
const LOOKED_FOR = ["Harbour logs", "Storms of 1941", "Rain gauges", "Parish diaries"];
const FOUND = [
  "Pushed the note; two readings disagree by a day",
  "Added 41 readings, none of them doubtful",
  "Nothing before 1890: the archive burned down",
  "Checked against the ship’s log, which agrees",
];
/** What an agent started that hands out work for days: 337 of them, some by those it started. */
const READERS = Array.from({ length: 337 }, (_, at) => {
  const isAtWork = at < 5;
  const lead = at % 6 === 5 ? `century-${at - (at % 6)}` : "century";
  const place = `${TOWNS[at % TOWNS.length]} · ${LOOKED_FOR[at % LOOKED_FOR.length]}`;
  return agent(`century-${at}`, `${place} ${1890 + (at % 97)}`, at * 13 * MINUTE + MINUTE, {
    parentId: lead,
    requestId: `start:${lead}:c${at}`,
    activity: isAtWork ? `Reading page ${at * 7 + 3} of the scans` : FOUND[at % FOUND.length],
    ...(isAtWork && { status: "running" }),
    ...(at === 9 && { needsYou: "question", activity: "Asks which of two spellings to keep" }),
    ...(at % 40 === 30 && {
      landings: [{ repo: SITE, branch: "main", stage: "merged", over: true }],
    }),
  });
});

/** A recording of 402 by 874, and the still that Cloudflare would cut from it. */
const film = (name) => ({
  type: "video/mp4",
  body: readFileSync(join(import.meta.dirname, "preview-films", `${name}.mp4`)),
  still: readFileSync(join(import.meta.dirname, "preview-films", `${name}.jpg`)),
});

const only = process.env.PREVIEW_ONLY?.split(",");
const agents = [
  agent("3f2a9c1e-5b7d-4e8a-9c0f-1a2b3c4d5e6f", "Mobile UI design critique", 40 * MINUTE, {
    parentId: "devloop",
    requester: "devloop",
    repo: APP,
  }),
  agent("sydney-dinner", "Sydney dinner tonight", 1 * MINUTE, {
    project: inProject("p-trip"),
    task: "Find amazing spots open for dinner tonight near Potts Point.",
  }),
  agent("sydney-itinerary", "Two days in Sydney", 3 * MINUTE, {
    project: inProject("p-trip"),
    task: "Plan Mon 28 and Tue 29 Dec around Bondi, the harbour, and Surry Hills.",
  }),
  agent("ferry", "Weekend on the island", 33 * MINUTE, {
    project: inProject("p-trip"),
    task: "We're at the port with three hours to kill. What shall we do?",
    activity: "Restaurant confirmed 21:00",
    unread: true,
    saidThrough: 10,
    needsAt: now - HOUR,
    saidAt: now - 33 * MINUTE,
    seenAt: now - 58 * MINUTE,
  }),
  agent("radar-filters", "Radar map filters", 6 * MINUTE, {
    repo: APP,
    task: "Build an interactive radar map view for our weather stations with rainfall intensity, station popups, and quick filters by region so we can compare coastal and inland towns.",
    activity: "Added walking-time & region filters and clustered overlapping pins",
  }),
  agent("waits", "What the agents wait for", 3 * HOUR, {
    repo: APP,
    activity: "Tests are the biggest wait; one agent is on them",
    replies: [
      "why do the nightly runs fail at the first step?",
      "150 of 380 hours, what are the other 230?",
      "how long does a full test run take on a laptop?",
    ],
    landings: [
      { repo: APP, branch: "station-bench", stage: "local", over: false },
      { repo: APP, branch: "agent/image-bench", stage: "pushed", over: false },
    ],
  }),
  ...["Tests: faster, and off the laptops", "Station images: design first"].map((name, at) =>
    agent(`waits-${at}`, name, 2 * HOUR, {
      parentId: "waits",
      requestId: `start:waits:a${at}`,
      repo: APP,
      ...(at === 0 && { status: "running" }),
    }),
  ),
  agent("devloop", "overnight-devloop", 2 * MINUTE, {
    repo: APP,
    unread: true,
    needsYou: "question",
    activity: "3 questions: Merge pull request 12?",
    asks: [
      {
        id: "merge",
        question: "Merge pull request 12?",
        why: "All checks are green and it only touches the test runner.",
        options: [
          { label: "Merge it", effect: "It goes to main and out with the next release." },
          { label: "Not yet", effect: "It stays open, and I go on with the skipped tests." },
        ],
        pick: "Merge it",
      },
      {
        id: "token",
        question: "How shall the four skipped tests get a GitHub token?",
        options: [
          { label: "I'll make one", effect: "I send you the steps; it takes two minutes." },
          { label: "Leave them skipped" },
        ],
        pick: "I'll make one",
      },
      { id: "name", question: "What shall the nightly run be called?", options: [] },
    ],
    landings: [{ repo: APP, branch: "devloop", stage: "open", pull: 12, over: false }],
    replies: [],
    usageInput: 477_300,
    usageCost: 12.23,
  }),
  agent("asks", "Rain alerts", 4 * MINUTE, {
    repo: APP,
    unread: true,
    needsYou: "question",
    activity: "Asks whether to open a pull request",
    landings: [{ repo: APP, branch: "rain-alerts", stage: "pushed", over: false }],
    replies: [],
    asks: [
      {
        id: "pull",
        question: "Open a pull request for the rain alerts?",
        why: "They work on my machine for Lisbon and Porto. I haven't tried a place without a rain radar.",
        options: [
          {
            label: "Open it",
            about: "Lisbon and Porto are right.",
            against: "A town without a radar may show no alert at all.",
            effect: "You review it on GitHub, and I watch its checks.",
          },
          { label: "Try more places first", effect: "About ten more minutes." },
        ],
        pick: "Open it",
      },
    ],
  }),
  agent("secret", "iPhone checks", 5 * MINUTE, {
    repo: APP,
    unread: true,
    needsYou: "question",
    activity: "Asks for a Limrun key",
    replies: [],
    asks: [
      {
        id: "limrun",
        question: "Add a Limrun key, so I can test the page on a real iPhone?",
        why: "Create a key under API keys and copy it. The free plan is enough.",
        options: [],
        secret: {
          name: "LIMRUN_API_KEY",
          use: {
            kind: "proxy",
            hosts: ["api.limrun.com"],
            header: "Authorization: Bearer {secret}",
          },
          link: "https://console.limrun.com/keys",
        },
      },
    ],
  }),
  agent("fill", "Library loans", 3 * MINUTE, {
    unread: true,
    needsYou: "question",
    activity: "Asks you to sign in to the library",
    replies: [],
    asks: [
      {
        id: "library",
        question: "Sign in to the library as ada@example.com?",
        why: "It wants your password, which I don't have.",
        options: [],
        shows: drawn("library-sign-in", "sign-in.svg"),
        fill: {
          site: "library.example.com",
          fields: [
            { label: "Letters in the picture", kind: "text", value: "rodimet" },
            { label: "Password", kind: "password" },
          ],
        },
      },
    ],
  }),
  agent("waiver", "Guided river walk", 4 * MINUTE, {
    unread: true,
    needsYou: "question",
    activity: "Asks what to put on the waiver",
    replies: [],
    asks: [
      {
        id: "waiver",
        question: "What should I put on the waiver for your river walk?",
        why: "The guide wants it signed before Saturday.",
        options: [],
        fill: {
          site: "waiver.example.com",
          fields: [
            { label: "Emergency contact", kind: "text" },
            {
              label: "Age group",
              kind: "select",
              options: ["18-35", "36-60", "60+"],
              value: "36-60",
            },
            {
              label: "Medical conditions or injuries",
              kind: "multi_select",
              options: ["Asthma", "Heart condition", "Back or joint injury", "Allergies"],
              other: true,
            },
            {
              label: "Country of residence",
              kind: "select",
              options: [
                "Australia",
                "Canada",
                "France",
                "Germany",
                "Ireland",
                "New Zealand",
                "United Kingdom",
                "United States",
              ],
              other: true,
            },
          ],
        },
      },
    ],
  }),
  agent("several", "Faster nightly runs", 4 * MINUTE, {
    repo: APP,
    unread: true,
    needsYou: "question",
    activity: "Asks which speedups to build",
    replies: [],
    asks: [
      {
        id: "several",
        question: "Which of these speedups shall I build?",
        why: "Each works without the others.",
        options: [
          { label: "Cache the map tiles", about: "Saves 4 minutes a night." },
          {
            label: "Run tests side by side",
            about: "Saves 9 minutes.",
            against: "Needs a second machine.",
            effect: "I add the machine and split the tests.",
          },
          { label: "Skip unchanged stations", about: "Saves 2 minutes on most nights." },
        ],
        multiple: true,
        picks: ["Cache the map tiles", "Run tests side by side"],
      },
    ],
  }),
  agent("several-seen", "Icons for the towns", 4 * MINUTE, {
    repo: APP,
    unread: true,
    needsYou: "question",
    activity: "Asks which icons to keep",
    replies: [],
    asks: [
      {
        id: "several-seen",
        question: "Which of these shall I keep?",
        options: [
          { label: "Bars", about: "Rain at a glance.", shows: drawn("forecast-bars", "bars.svg") },
          {
            label: "A line",
            about: "Shows how the days follow each other.",
            shows: drawn("forecast-line", "line.svg"),
          },
          { label: "Icons", shows: drawn("forecast-icons", "icons.svg") },
        ],
        multiple: true,
        picks: ["Bars", "Icons"],
      },
    ],
  }),
  agent("connect", "Send button for Gmail", 4 * MINUTE, {
    unread: true,
    needsYou: "question",
    activity: "Asks you to sign in to Google",
    replies: [],
    asks: [
      {
        id: "sender",
        question: "Sign in to Google for your Send button?",
        why: "Google wants your passkey, which I don't have.",
        options: [],
        connect: {
          connector: "gmail",
          purpose: "send",
          service: "Gmail",
          serviceId: "gmail",
          client: "506412907731-8h2k1v.apps.googleusercontent.com",
        },
      },
    ],
  }),
  agent("forecast", "Forecast screen", 6 * MINUTE, {
    repo: APP,
    unread: true,
    needsYou: "question",
    activity: "2 questions: How shall the week look?",
    replies: [],
    asks: [
      {
        id: "week",
        question: "How shall the week look?",
        options: [
          {
            label: "Bars",
            about: "Rain at a glance.",
            against: "Less room for the temperature.",
            effect: "I build it today.",
            shows: drawn("forecast-bars", "bars.svg"),
          },
          {
            label: "A line",
            about: "Shows how the days follow each other.",
            effect: "I build it today.",
            shows: drawn("forecast-line", "line.svg"),
          },
          { label: "Try both", about: "A switch at the top changes it.", shows: FORECAST },
          { label: "Leave it as it is" },
        ],
        pick: "A line",
      },
      {
        id: "forecast-release",
        question: "Release the new icons?",
        shows: drawn("forecast-icons", "icons.svg"),
        options: [{ label: "Release them" }, { label: "Wait" }],
        pick: "Release them",
      },
    ],
  }),
  agent("machines", "Cloudflare costs on 27 December", 4 * HOUR, {
    repo: APP,
    unread: true,
    needsYou: "question",
    activity: "2 questions: Keep the Hugging Face token?",
    replies: [],
    asks: [
      {
        id: "token",
        question: "Keep the Hugging Face token you added, now that the upload is done?",
        shows: drawn("charts-dark", "upload.svg"),
        options: [{ label: "Keep it" }, { label: "Remove it" }],
        pick: "Keep it",
      },
      {
        id: "sizes",
        question:
          "Add bigger machines for real builds: 4/8 and 8/16 CPUs/GB on Cloudflare, Sailbox up to 8/16, and Rust-friendly backups?",
        why: "Ours stop at 4 CPUs/6 GB; 2 GB machines got killed on a big Rust build and a web install. 4/8 builds Rust twice as fast as 2/4 for about the same cost. Bigger limits cost nothing on Sailbox, which bills use.",
        shows: drawn("charts-light", "prices.svg"),
        options: [
          {
            label: "Yes, all three",
            about:
              "Proper Rust and web-app builds work; sizes picked per project; light agents keep small machines.",
            against: "A project that picks 8/16 pays more per busy hour.",
            effect:
              "An agent adds 4/8 and 8/16 sizes and a 'short of CPU' move-up, raises Sailbox limits, fixes backup file times and skips Rust's target folder, then releases and verifies.",
          },
          {
            label: "Only backups now",
            about: "No-regrets Rust fix; sizes later when you start real builds.",
            against: "Big builds still get killed on 2 GB.",
            effect: "Only the backup changes ship.",
          },
          { label: "Not yet", effect: "No change." },
        ],
        pick: "Yes, all three",
      },
    ],
  }),
  agent("films", "Message box above the keyboard", 7 * MINUTE, {
    repo: APP,
    unread: true,
    saidThrough: 4,
    activity: "The message box stays above the keyboard",
  }),
  agent("failed", "Upgrade the map library", 25 * MINUTE, {
    repo: APP,
    status: "failed",
    unread: true,
    needsYou: "failure",
    activity: "Your credit balance is too low",
  }),
  agent("approval", "Reply to the venue", 50 * MINUTE, {
    status: "waiting_approval",
    pendingApprovals: 1,
    needsYou: "approval",
  }),
  agent("letters", "Letters to the archives", 9 * HOUR, {
    status: "waiting_approval",
    pendingApprovals: 1,
    needsYou: "approval",
    plan: {
      steps: [
        "Find what needs a person to answer",
        "Put the January letters back on their days",
        "Have three agents draft what can go now",
      ],
      done: 3,
    },
    schedules: [
      ...[27, 5, 4, 11].map((days, at) => ({
        id: `letters-${at}`,
        time: { once: now + days * DAY },
        message: "Look whether the reading room has reopened, and write to it if so.",
        nextAt: now + days * DAY,
      })),
      {
        id: "letters-daily",
        name: "Letters and leads",
        message: "Read what came in overnight and say what is worth an answer.",
        ...everyDay(9, 10),
      },
    ],
  }),
  ...["The county library", "The national library", "Letters not yet sent"].map((name, at) =>
    agent(`letters-${at}`, `Liaison · ${name}`, 9 * HOUR, {
      parentId: "letters",
      requestId: `start:letters:a${at}`,
      activity: "Drafted the letter and gave it back",
    }),
  ),
  agent("notes", "Notes on the launch", 3 * DAY, {
    pinned: true,
    pinOrder: 0,
    activity: "Added the two dates you gave",
  }),
  agent("reading", "Reading list for the trip", 4 * DAY, {
    pinned: true,
    pinOrder: 1,
    activity: "Kept the three you starred",
  }),
  agent("budget", "Household budget", 6 * DAY, {
    pinned: true,
    pinOrder: 2,
    activity: "Brought December in",
  }),
  agent("parish", "Find the parish records", 5 * MINUTE, {
    project: inProject("p-app"),
    sandbox: true,
    needsYou: "question",
    activity: "Sign in to the archive",
  }),
  agent("works", "Offline mode", 7 * MINUTE, {
    plan: {
      steps: [
        "Read how the page is cached",
        "Keep the last list on the device",
        "Run the offline tests",
        "Try it in five old browsers",
        "Release it",
      ],
      done: 2,
    },
    repo: APP,
    status: "running",
    sandbox: true,
    activity: "Running the offline tests",
  }),
  agent("child", "Check the old browsers", MINUTE, {
    repo: APP,
    parentId: "works",
    requestId: "start:works:s0",
    status: "running",
    activity: "Reading src/offline.ts",
  }),
  ...["Safari 15", "Firefox ESR", "Samsung Internet", "Chrome on Android 10"].map((browser, at) =>
    agent(`reader-${at}`, `Try ${browser}`, (at + 2) * 20 * MINUTE, {
      repo: APP,
      parentId: "works",
      requestId: `start:works:s${at + 1}`,
      activity:
        at === 2 ? "Asks whether to go on without a device" : `Offline mode works in ${browser}`,
      ...(at === 2 && { needsYou: "question" }),
    }),
  ),
  agent("battery", "Battery use on phones", 50 * MINUTE, {
    repo: APP,
    activity: "Started a check of the real draw, goes on once it is back",
  }),
  agent("battery-draw", "Measure the real draw", 2 * MINUTE, {
    repo: APP,
    parentId: "battery",
    requestId: "start:battery:b0",
    status: "running",
    activity: "Measuring with the screen on",
  }),
  agent("battery-probe", "Find a power probe", 4 * HOUR, {
    repo: APP,
    parentId: "battery",
    requestId: "start:battery:b1",
    activity: "Found one that reads once a second",
  }),
  agent("merged", "Dark mode for the charts", 2 * HOUR, {
    repo: APP,
    unread: true,
    activity: "Merged, checks green",
    landings: [{ repo: APP, branch: "dark-charts", stage: "released", pull: 38, over: true }],
  }),
  agent("choice", "Pick a font for the headings", 5 * HOUR, {
    repo: SITE,
    needsYou: "question",
    seenAt: now - 4 * HOUR,
    activity: "Offers three fonts to choose from",
    replies: [
      "show me the three side by side on a phone",
      "drop the old font from those two pages too",
      "why does Inter get hard to read in the small headings?",
    ],
  }),
  agent("typo", "Typos on the about page", DAY, {
    repo: SITE,
    activity: "Fixed 4 typos and pushed them to main",
    landings: [{ repo: SITE, branch: "main", stage: "merged", over: true }],
  }),
  agent("footer", "Footer links", 2 * DAY, {
    repo: SITE,
    activity: "Ready for you to merge, pull request 9",
    landings: [{ repo: SITE, branch: "footer", stage: "merged", pull: 9, over: true }],
  }),
  agent("gift", "A present for Grace", 5 * HOUR, {
    needsYou: "question",
    activity: "Asks whether the green scarf or the teapot",
    later: { at: now - HOUR, until: now + 20 * HOUR },
  }),
  agent("visa", "Visa rules for Australia", 2 * DAY, {
    activity: "An eVisitor takes about a day",
    later: { at: now - DAY, until: now - 10 * MINUTE },
  }),
  agent("trains", "Trains to Lisbon", 2 * DAY, { activity: "Found 2 routes under 24 hours" }),
  agent("pull", "Faster start-up", 3 * HOUR, {
    repo: APP,
    watches: [PULL],
    portals: [{ port: 5173, title: "Weather app", path: "/" }],
    activity: "Opened a pull request, waits for its checks",
    landings: [{ repo: APP, branch: "faster-start", stage: "open", pull: 41, over: false }],
  }),
  agent("pushed", "Smaller map tiles", 6 * MINUTE, {
    repo: APP,
    unread: true,
    watches: [`https://github.com/${APP}/commit/4416b93a1c0de5f2b7a9d3e8c6f1a0b4d2e7c9f1`],
    activity: "Pushed to main, releases once the checks pass",
    landings: [{ repo: APP, branch: "main", stage: "merged", over: false }],
  }),
  agent("later", "Renewing the TLS certificate for weather-app", 12 * MINUTE, {
    repo: SITE,
    activity: "Asked for a new certificate, looks again in an hour",
  }),
  agent("later-check", "Check TLS certificate renewal status", 11 * MINUTE, {
    repo: SITE,
    parentId: "later",
    requestId: "start:later:c0",
    schedules: [
      {
        id: "s2",
        time: { once: now + 48 * MINUTE },
        message: "Look whether the certificate was renewed, and say so.",
        nextAt: now + 48 * MINUTE,
      },
    ],
    activity: "Looks again in 48 min",
  }),
  agent("command", "Fewer retries on a bad line", 4 * MINUTE, {
    repo: APP,
    schedules: [
      {
        id: "s9",
        time: { once: now + 26 * MINUTE },
        message: "Running the live tests",
        doing: "Running the live tests",
        isCommand: true,
        nextAt: now + 26 * MINUTE,
        startedAt: now - 4 * MINUTE,
        maxMinutes: 30,
      },
    ],
    activity: "Halved the retries, waits for the live tests",
  }),
  agent("month", "Has the refund arrived", 20 * MINUTE, {
    schedules: [
      {
        id: "s3",
        time: { once: now + 30 * DAY },
        message: "Look whether the refund has arrived, and say so.",
        nextAt: now + 30 * DAY,
      },
    ],
    activity: "No refund yet, looks again in a month",
  }),
  agent("archives", "Family archives", 3 * MINUTE, {
    repo: SITE,
    unread: true,
    watches: [`https://github.com/${SITE}/commit/1ed433a1c0de5f2b7a9d3e8c6f1a0b4d2e7c9f12`],
    schedules: [
      {
        id: "s7",
        message: "Check the archives for new registers.",
        script: "python3 tools/archive_news.py",
        ...everyDay(7, 50),
        last: { at: now - 5 * HOUR, result: "failed", why: "HTTP Error 522" },
      },
    ],
    activity: "Sent the enquiry to the Lozère archives",
  }),
  agent("tides", "Tide tables", 30 * MINUTE, {
    repo: SITE,
    unread: true,
    watches: [`https://github.com/${SITE}/pull/12`],
    schedules: [
      {
        id: "s8",
        time: { at: "06:00", timeZone: "Europe/London" },
        message: "Fetch today's tides.",
        nextAt: now - 7 * HOUR,
        last: { at: now - 31 * HOUR, result: "woke" },
        runs: { all: 12, woke: 12 },
      },
    ],
    activity: "Added the tides for Faro",
  }),
  agent("keeper", "weather-api-keeper", DAY, {
    watches: [
      "https://dash.cloudflare.com/?to=/:account/workers/services/view/weather-api/production/issues",
    ],
    activity: "No failures since the fix",
  }),
  agent("trip", "Two weeks from Sydney to Cairns", 6 * HOUR, {
    topics: {
      at: now - 6 * HOUR,
      list: [
        {
          title: "Dinner tonight",
          state: "yours",
          note: "The wine bar, 3 minutes' walk, open to midnight. Or the Italian, or the oden place.",
        },
        {
          title: "Dinners Mon 28 and Tue 29",
          state: "open",
          note: "Nothing booked. The Chinese restaurant had tables on Monday.",
        },
        {
          title: "The fish restaurant",
          state: "open",
          note: "Watching for a table, every 30 minutes until Wed 18:00.",
        },
        {
          title: "Highlights for Grace",
          state: "later",
          note: "Three salons found, with times on Tue and Wed.",
        },
        {
          title: "The rooftop, Wed 30 Dec, 19:30",
          state: "done",
          note: "Booked for 2. Free to cancel until Tue 19:30.",
        },
      ],
    },
    project: inProject("p-trip"),
    activity: "Drafted a route with five stops",
  }),
  agent("daily", "Morning sign-ups", 15 * HOUR, {
    schedules: [
      MORNING,
      {
        id: "s10",
        name: "Letters and leads",
        message: "Read what came in overnight and say what is worth an answer.",
        script: "node scripts/letters.mjs",
        ...everyDay(9, 10),
      },
      {
        id: "s11",
        name: "Did the cost fixes hold?",
        message: "Compare yesterday's bill with the week before, and say what stands out.",
        ...everyDay(13, 0, "woke"),
      },
      {
        id: "s12",
        name: "What happened today",
        message: "Sum up the day in five lines.",
        ...everyDay(21, 30, "woke"),
      },
      {
        id: "s13",
        name: "Water the plants",
        message: "Remind me to water the plants.",
        isPaused: true,
        ...everyDay(18, 0, "woke"),
      },
      {
        id: "s14",
        name: "Look over the launch checklist",
        message: "Go through the launch checklist and say what is missing.",
        time: { once: clockAt(10, 0, 1) },
        nextAt: clockAt(10, 0, 1),
      },
      {
        id: "s15",
        name: "See if the new map helps",
        message: "Compare how long people look at the new map with the old one.",
        time: { once: clockAt(9, 0, 4) },
        nextAt: clockAt(9, 0, 4),
      },
    ],
    activity: "12 new sign-ups since yesterday",
  }),
  agent("fares", "Lisbon fares", 9 * HOUR, {
    schedules: [
      {
        id: "s5",
        time: { everyMinutes: 360 },
        message: "Say when a flight to Lisbon in May costs less than £90, and which one.",
        script: "node fares.mjs LIS --below 90",
        maxMinutes: 10,
        nextAt: now - 2 * HOUR,
        last: { at: now - 8 * HOUR, result: "quiet" },
        runs: { all: 19, woke: 1 },
      },
    ],
    activity: "Nothing below £90 yet",
  }),
  agent("links", "Broken links on the site", 3 * DAY, {
    schedules: [
      {
        id: "s6",
        time: { everyMinutes: 60 },
        message: "Fix links that no longer lead anywhere.",
        script: "npx linkinator https://weather.example --recurse --silent",
        maxMinutes: 10,
        nextAt: now + 20 * MINUTE,
        last: { at: now - 40 * MINUTE, result: "quiet" },
        runs: { all: 212, woke: 4 },
      },
    ],
    activity: "Mended two links in the footer",
  }),
  agent("patches", "Security patches", 25 * MINUTE, {
    repo: APP,
    schedules: [
      {
        id: "s9",
        name: "Watch for weather-app security patches",
        time: { everyMinutes: 30 },
        message:
          "Read what GitHub says about weather-app's packages, and update those with a hole.",
        script: "node scripts/patches.mjs",
        maxMinutes: 10,
        nextAt: now + 5 * MINUTE,
        last: { at: now - 25 * MINUTE, result: "quiet" },
        runs: { all: 96, woke: 2 },
      },
    ],
    activity: "Named the schedule",
  }),
  ...["Update the map library", "Read the sign-in code", "Try the new image parser"].map(
    (name, index) =>
      agent(`patch-${index}`, name, (index + 1) * HOUR, {
        repo: APP,
        parentId: "patches",
        activity: "Done, nothing left open",
      }),
  ),
  agent("century", "A century of weather, town by town", 4 * MINUTE, {
    activity: "Handed out the next five towns",
  }),
  ...READERS,
  agent("old", "Compare hosting prices", 20 * DAY, { activity: "Sent a table of 5 hosts" }),
  agent("gone", "First sketch of the icon", 30 * DAY, {
    archivedAt: now - 29 * DAY,
    activity: "The cloud on dark blue is the one to keep",
  }),
  agent("gone-colours", "Colours for the icon", 30 * DAY, {
    archivedAt: now - 29 * DAY,
    parentId: "gone",
    requestId: "start:gone:c0",
  }),
  agent("gone-long", "Everything we packed for three weeks in the rain", 31 * DAY, {
    archivedAt: now - 30 * DAY,
    activity: "Sent the list and what we never used",
  }),
  agent("gone-long-help", "Weigh the bags", 31 * DAY, {
    archivedAt: now - 30 * DAY,
    parentId: "gone-long",
    requestId: "start:gone-long:c0",
  }),
  agent("theirs-read", "Why sign-ups dipped in March", 40 * MINUTE, {
    owner: "grace",
    requester: "grace",
    repo: APP,
    sharing: "view",
    access: "view",
    activity: "Found the cause: the form timed out on slow phones",
  }),
  agent("theirs-prompt", "Plan the offsite", 3 * HOUR, {
    owner: "grace",
    requester: "grace",
    sharing: "prompt",
    access: "prompt",
    activity: "Compared three venues near Lisbon",
  }),
  agent("theirs-child", "Ask the venues for prices", 4 * HOUR, {
    owner: "grace",
    requester: "grace",
    parentId: "theirs-prompt",
    sharing: "prompt",
    access: "prompt",
    activity: "Two of three venues answered",
  }),
].filter(({ id }) => only === undefined || only.includes(id));

const recordsTo = process.env.PREVIEW_RECORDS;
const linkTo = ({ id, name }, at = Date.now()) => ({
  agent: id,
  title: name,
  url: `https://shared.example.dev/${Buffer.from(`/agents/${id}/link`).toString("base64url").slice(-22)}`,
  at,
  messages: 12,
  files: 3,
});
const publicLinks = new Map(
  agents.flatMap((agent) =>
    agent.id === "sydney-itinerary" || agent.id === "works"
      ? [[`/agents/${agent.id}/link`, linkTo(agent, Date.now() - 86_400_000)]]
      : [],
  ),
);
const workspace = {
  me: {
    owner: "ada",
    role: process.env.PREVIEW_ROLE === "member" ? "member" : "admin",
    ...(recordsTo !== undefined && { recordsUse: true }),
  },
  sharing: "private",
  members: [
    { owner: "ada", displayName: "Ada Lovelace", role: "admin", email: "ada@example.com" },
    { owner: "grace", displayName: "Grace Hopper", role: "member", email: "grace@example.com" },
    { owner: "alan", displayName: "Alan", role: "member", email: null },
    { owner: "old-laptop", displayName: "Charles", role: "member", email: "charles@example.com" },
  ].map((member) => ({ ...member, disabled: member.owner === "old-laptop" })),
};

function memberRecord({ owner, displayName, role, email, disabled }) {
  return {
    owner,
    displayName,
    role,
    createdAt: now,
    ...(email && { email }),
    ...(disabled && { disabledAt: now }),
  };
}

function workspaceAnswer(method, kind, id, body, query) {
  if (kind === "projects" && method === "GET") {
    return {
      projects: projects.map((project) => ({
        ...project,
        agents: agents.filter(
          (one) =>
            one.project?.id === project.id &&
            one.parentId === undefined &&
            one.archivedAt === undefined,
        ).length,
      })),
    };
  }
  if (kind === "projects" && method === "DELETE") {
    projects = projects.filter((project) => project.id !== id);
    for (const one of agents.filter((known) => known.project?.id === id)) {
      delete one.project;
    }
    return { removed: id };
  }
  if (kind === "projects") {
    const taken = projects.some(
      (project) => project.id !== id && project.name.toLowerCase() === body.name?.toLowerCase(),
    );
    if (taken) {
      return undefined;
    }
    const project = projects.find((known) => known.id === id) ?? { id: randomUUID() };
    Object.assign(project, body);
    for (const key of ["repo", "sharing", "sandboxSize"]) {
      if (project[key] === null) {
        delete project[key];
      }
    }
    projects = [...projects.filter((known) => known.id !== project.id), project].toSorted((a, b) =>
      a.name.localeCompare(b.name),
    );
    for (const one of agents.filter((known) => known.project?.id === project.id)) {
      one.project = inProject(project.id);
      Object.assign(one, body.sharing && { sharing: body.sharing });
    }
    return project;
  }
  if (kind === "workspace") {
    Object.assign(workspace, method === "PUT" && { sharing: body.sharing });
    const members =
      workspace.me.role === "admin"
        ? workspace.members.map((member) => ({ ...member, primary: member.owner === "ada" }))
        : workspace.members
            .filter((member) => !member.disabled)
            .map(({ owner, displayName }) => ({ owner, displayName }));
    return { ...workspace, members };
  }
  if (kind === "app-events") {
    if (method === "PUT") {
      workspace.me.recordsUse = body.on;
      return { on: body.on };
    }
    return { ok: true };
  }
  if (kind !== "users") {
    return undefined;
  }
  const member = workspace.members.find(({ owner }) => owner === (id ?? body.owner));
  if (method === "DELETE") {
    return memberRecord(Object.assign(member, { disabled: true }));
  }
  const { keepDisabled, email, ...details } = body;
  const saved = member ?? { displayName: body.owner, role: "member", email: null };
  if (member === undefined) {
    workspace.members.push(saved);
  }
  Object.assign(saved, details, {
    disabled: keepDisabled === true && saved.disabled === true,
    email: email === undefined ? saved.email : email.trim().toLowerCase() || null,
  });
  return memberRecord(saved);
}

const ARCHIVE_LETTER = `Hello,

The manuscripts department of the national library pointed me to your society for a small search in its reading room. Your site says the transcription service is closed for now, but I am writing all the same to ask whether you could take on a single search, or else when the service should reopen.

I am working on the history of my family, the Lovelaces of Ockham and East Horsley in the seventeenth century, and I would like to order copies of the papers that concern them in two volumes that have not been photographed:

- Manuscript 28468 (volume 1984), under the name "Lovelace";
- Manuscript 28525 (volume 2041), under the name "Loveless" (this second volume needs leave to be read because of its state, and may concern another family).

The aim would only be to note the numbers of the files and the leaves that matter, with a few words on what is there, so that I can then order the photographs from the library.

Could you tell me whether such a search is possible and, if so, when you could do it and roughly what it would cost?

Thank you very much for your answer.

Kind regards,

Ada Lovelace`;

let approvals = [
  {
    key: "ab".repeat(32),
    agentId: "approval",
    taskId: "1",
    tool: "gmail__send_message",
    arguments: {
      to: ["venue@example.com"],
      subject: "Saturday",
      htmlBody:
        '<p>Hi Charles,</p><p>We will be 40 people, from 18:00. <a href="https://example.com/menus/winter?for=eight&amp;v=2">This menu</a> would suit us, and so would the older one: https://example.com/plain</p><ul><li>Two vegetarians</li><li>One nut allergy</li></ul><p>Could you keep the terrace for us?</p><p>Ada</p>',
    },
    draft: { mail: "gmail", isOwnSend: true, from: "ada@example.com" },
    until: now + DAY,
  },
  {
    key: "cd".repeat(32),
    agentId: "letters",
    taskId: "1",
    tool: "gmail__send_message",
    arguments: {
      to: ["search@students.example.org"],
      subject: "Finding two files in the reading room — volumes 1984 and 2041",
      body: ARCHIVE_LETTER,
      reason:
        "The national library named this students’ society for the search in volumes 1984 and 2041. Their service is closed for now, so this asks if they’d take one search, and what it costs.",
    },
    draft: { mail: "gmail", isOwnSend: true, from: "ada@example.com" },
    until: now + 15 * HOUR,
  },
];

if (process.env.PREVIEW_APPROVAL !== undefined) {
  Object.assign(
    approvals[0],
    { draft: undefined },
    JSON.parse(readFileSync(process.env.PREVIEW_APPROVAL, "utf8")),
  );
}

function decide(key, { agentId }) {
  approvals = approvals.filter((one) => one.key !== key || one.agentId !== agentId);
  Object.assign(
    agents.find(({ id }) => id === agentId),
    { status: "idle", pendingApprovals: 0, needsYou: undefined },
  );
  tell(agentId, { type: "update", entries: [], live: live(agentId) });
  return { ok: true };
}

const said = (id, text, at, more = {}) => ({
  id,
  role: "user",
  parts: [{ type: "text", text }],
  source: "user",
  author: "ada",
  at,
  ...more,
});
const answered = (id, text, at) => ({
  id,
  role: "assistant",
  parts: [{ type: "text", text }],
  at,
  model: "anthropic/claude-opus-5-5",
  context: 84_000,
  cached: 0.93,
});

/** As the Worker sends them: what isn't text, as JSON. */
const asText = (args) =>
  Object.fromEntries(
    Object.entries(args).map(([name, value]) => [
      name,
      typeof value === "string" ? value : JSON.stringify(value),
    ]),
  );
const calls = (id, callId, name, args, at) => ({
  id,
  role: "assistant",
  parts: [{ type: "tool_call", callId, name, arguments: asText(args) }],
  at,
});
const results = (id, callId, name, text, at) => ({
  id,
  role: "tool",
  parts: [{ type: "tool_result", callId, name, text, isError: false }],
  at,
});
const sentAs = (id, name, type = "image/svg+xml") =>
  `Uploaded file "${name}" (900 bytes, ${type}). fileId=${id}`;

const REPORT = `All lanes are merged and the checks pass. Here is where things stand.

**What changed**

- **Sandbox WebSockets:** \`Egress\` now removes the doubled \`Upgrade\` header, so Node accepts the answer.
- \`flock\` **errors:** they no longer appear above command output.

**Still open**

- **Design review:** agent 3f2a9c1e found two layout bugs on the phone; its notes are in 3f2a9c1e-5b7d-4e8a-9c0f-1a2b3c4d5e6f.

- **After the release:** run the commands in \`e2e.md\` from a new agent. My end-to-end runs used a small local workaround for WebSockets, because my sandbox was on the release before that fix.
- **For Ada:** the four skipped tests need a GitHub token that can only read this repository. Store it with \`cloud-agents secrets set E2E_GITHUB_TOKEN --env --repo ada/weather-app\`.

\`\`\`sh
npm run test:e2e > /tmp/e2e.log 2>&1 &
\`\`\`

| Suite | Passed | Time |
| --- | --- | --- |
| full | 22 of 26 | 8:45 |
| smoke | 4 of 4 | 1:10 |

Shall I merge [pull request 12](https://github.com/ada/weather-app/pull/12)?`;

const WAITS = `Yes, and it's the biggest wait: since 26 December the agents' commands took 380 hours, and tests were 150 of them. Station images don't shorten a test, so I've started waits-0 on tests alone.

**Where it stands:**
- **GitHub now runs them for free.** With the repository public, its standard runners cost nothing.
- **Most still run on the agents' own machines:** 93 of 109 runs since 1 January.
- **The nightly runs keep failing** at the first step, which may be why.

**What waits-0 will do:**
1. **Find out why tests still run locally,** from what the agents wrote around those runs, and fix that.
2. **Make GitHub the quick way:** split the slow suites over several machines, and keep installs between runs.
3. **Make the suites faster** where the time goes: the slowest files, and the tests that are run again.
4. **Measure before and after:** how long an agent waits for a full check, and how many hours tests take a day.

**Chose for you:** I started this without asking, as it only moves work to free machines.

**Left open:**
- **The tests:** the numbers from waits-0, before and after.
- **Releases are blocked:** the build can't see the public repository until its GitHub app is let in.
- **Station images:** what waits-1 builds.
- **The trial of two providers:** it runs until Saturday 2 January, 12:00.`;

const HANDED = `**The charts now follow the system theme, and it is released.** Reload the page to see it.

**What I chose for you**
- **Blue rain bars:** the same accent blue in both themes, so that they read the same by day and by night.
- **No switch:** the page follows the phone's setting. A switch of its own would take one more commit.

**What I checked**
- **Tests:** 212 unit tests and the 14 browser tests pass.
- **By eye:** both themes, at a phone's and a desktop's size.
- **Not checked:** Safari on a real iPhone, as I have none here.

**Left open:** the printed report still has a white background. Nobody has asked for it to follow.

**What changed**
- \`src/charts/theme.ts\` is new and holds every colour a chart uses. The nine charts read it and no longer name a colour themselves.
- The axis labels had a contrast of 2.8 to 1 on the dark background. They now have 7.1 to 1.
- The legend redraws when the theme changes while the page is open.

**To go back:** revert \`4f1c9ab\`; nothing else depends on it.

**Links**
- [Pull request 38](https://github.com/ada/weather-app/pull/38)
- [The build](https://example.com/build/381)
- [notes.md](file:///workspace/notes.md)`;

const ran = (row) => ({
  ...row,
  last: { at: Date.now(), result: "quiet" },
  runs: { all: (row.runs?.all ?? 0) + 1, woke: row.runs?.woke ?? 0 },
});

const previewPhoto = (bg1, bg2, label, sub) => ({
  type: "image/svg+xml",
  body: `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360" viewBox="0 0 640 360"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="${bg1}"/><stop offset="100%" stop-color="${bg2}"/></linearGradient></defs><rect width="640" height="360" fill="url(#g)"/><circle cx="520" cy="90" r="110" fill="rgba(255,255,255,0.1)"/><circle cx="120" cy="310" r="140" fill="rgba(0,0,0,0.14)"/><text x="32" y="294" fill="#fff" font-family="system-ui,sans-serif" font-size="30" font-weight="700">${label}</text><text x="32" y="328" fill="rgba(255,255,255,0.82)" font-family="system-ui,sans-serif" font-size="18">${sub}</text></svg>`,
});

const drawing = (width, height, marks) => ({
  type: "image/svg+xml",
  body: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}"><rect width="100%" height="100%" fill="#1d3557"/><g fill="#f6d9c8" stroke="#f6d9c8">${marks}</g></svg>`,
});

const chart = (paper, ink, bar) => ({
  type: "image/svg+xml",
  body: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 390 700" width="390" height="700"><rect width="100%" height="100%" fill="${paper}"/><text x="28" y="80" fill="${ink}" font-family="system-ui,sans-serif" font-size="30" font-weight="700">Rain this week</text><g fill="${bar}">${[
    220, 90, 160, 300, 260, 120, 60,
  ]
    .map(
      (high, day) =>
        `<rect x="${30 + day * 48}" y="${560 - high}" width="32" height="${high}" rx="8"/>`,
    )
    .join("")}</g><g fill="${ink}" font-family="system-ui,sans-serif" font-size="18">${[
    "M",
    "T",
    "W",
    "T",
    "F",
    "S",
    "S",
  ]
    .map((letter, day) => `<text x="${38 + day * 48}" y="596">${letter}</text>`)
    .join("")}</g></svg>`,
});

const PREVIEW_FILES = new Map([
  ["film-before", film("before")],
  ["film-after", film("after")],
  ["charts-light", chart("#ffffff", "#c4c8d4", "#4d7cff")],
  ["charts-dark", chart("#181a30", "#f3e9e2", "#8fb0ff")],
  [
    "forecast-bars",
    drawing(
      390,
      700,
      [220, 90, 160, 300, 260, 120, 60]
        .map(
          (high, day) =>
            `<rect x="${30 + day * 48}" y="${600 - high}" width="32" height="${high}" rx="8"/>`,
        )
        .join(""),
    ),
  ],
  [
    "library-sign-in",
    {
      name: "Sign-in.svg",
      type: "image/svg+xml",
      body: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 700 330" font-family="sans-serif" font-size="22" fill="#223"><path fill="#fff" d="M0 0h700v330H0z"/><path fill="#e8eaf0" d="M0 0h700v44H0z"/><text x="20" y="30">library.example.com</text><text x="40" y="98" font-size="30" font-weight="700">Welcome back</text><g font-family="serif" font-style="italic" font-size="44" fill="#356"><text x="44" y="160" rotate="8 -6 9 -9 5 -5 8" letter-spacing="9">rodimet</text></g><g fill="none" stroke="#99a" stroke-width="2"><rect x="300" y="120" width="360" height="52" rx="8"/><rect x="40" y="226" width="620" height="60" rx="8"/></g><path stroke="#356" stroke-width="2" d="M40 150l210-14"/><text x="40" y="212">Password</text></svg>`,
    },
  ],
  [
    "forecast-line",
    drawing(
      390,
      700,
      `<path d="M30 420L84 330 138 380 192 240 246 290 300 410 354 470" fill="none" stroke-width="8"/>`,
    ),
  ],
  [
    "forecast-icons",
    drawing(
      800,
      320,
      [120, 310, 500, 690].map((x) => `<circle cx="${x}" cy="160" r="60"/>`).join(""),
    ),
  ],
  [
    "forecast-page",
    {
      type: "text/html; charset=utf-8",
      body: livePage(
        `<main style="padding:24px"><h1>This week</h1><button onclick="week.textContent = week.textContent === 'Bars' ? 'Line' : 'Bars'">Switch</button><p id="week">Bars</p><label style="display:grid;gap:8px;margin-top:160px">What to change<input style="font:inherit;padding:10px"></label></main>`,
      ),
    },
  ],
  [
    "photo-odenbar",
    previewPhoto("#3b281c", "#8c5132", "O'denbar UMAMI", "Dashi oden counter · Macleay St"),
  ],
  [
    "photo-labuvette",
    previewPhoto("#2c1f2e", "#7a3b4e", "La Buvette", "Natural wine &amp; French bistro"),
  ],
  ["photo-chochosan", previewPhoto("#1f2e33", "#3b6b70", "Cho Cho San", "Modern Japanese izakaya")],
  ["photo-apollo", previewPhoto("#1d3557", "#457b9d", "The Apollo", "Greek taverna · Potts Point")],
  [
    "map-sydney-dinner-v1",
    {
      type: MAP_VIEW_TYPE,
      body: JSON.stringify({
        version: 1,
        viewId: "sydney-dinner",
        title: "Sydney Dinner Tonight · Sun 27 Dec",
        subtitle: "First pass: 2 spots near Potts Point",
        mode: "places",
        route: false,
        pickPrompt: "Pick for tonight",
        anchor: {
          name: "Circular Quay Station",
          lat: -33.8612,
          lng: 151.2108,
          note: "Starting point",
        },
        places: [
          {
            id: "odenbar",
            name: "O'denbar UMAMI",
            lat: -33.8707,
            lng: 151.2254,
            category: "food",
            area: "Potts Point",
            address: "119 Macleay St, Potts Point",
          },
        ],
      }),
    },
  ],
  [
    "map-sydney-dinner",
    {
      type: MAP_VIEW_TYPE,
      body: JSON.stringify({
        version: 1,
        viewId: "sydney-dinner",
        title: "Sydney Dinner Tonight · Sun 27 Dec",
        subtitle: "6 spots open late near Circular Quay",
        mode: "places",
        route: false,
        pickPrompt: "Pick for tonight",
        anchor: {
          name: "Circular Quay Station",
          lat: -33.8612,
          lng: 151.2108,
          note: "Starting point",
        },
        places: [
          {
            id: "odenbar",
            name: "O'denbar UMAMI",
            lat: -33.8707,
            lng: 151.2254,
            category: "food",
            area: "Potts Point",
            address: "119 Macleay St, Potts Point",
            rating: "4.9★",
            price: "$$",
            hours: "Open to 10:30pm",
            distance: "2 min walk",
            status: "Happy hour 9–10pm right now · walk-in",
            statusTone: "positive",
            note: "Cozy dashi-broth oden counter (daikon, egg, sashimi, sake) right up the street.",
            tags: ["Walkable", "Japanese", "Walk-in"],
            url: "https://odenbarumami.com.au/",
            phone: "+61 2 9357 4555",
            photos: [{ fileId: "photo-odenbar", caption: "O'denbar UMAMI counter" }],
          },
          {
            id: "labuvette",
            name: "La Buvette",
            lat: -33.8701,
            lng: 151.2237,
            category: "drink",
            area: "Potts Point",
            address: "Challis Ave, Potts Point",
            rating: "1 Hat",
            price: "$$$",
            hours: "Open to midnight",
            distance: "3 min walk",
            status: "Street tables walk-in until midnight",
            statusTone: "positive",
            note: "Tiny French wine bar from the Bar Copains team: comté gougères, snails, steak au poivre.",
            tags: ["Walkable", "French", "Walk-in"],
            photos: [{ fileId: "photo-labuvette", caption: "La Buvette wine bar" }],
          },
          {
            id: "chochosan",
            name: "Cho Cho San",
            lat: -33.8712,
            lng: 151.2251,
            category: "food",
            area: "Potts Point",
            address: "73 Macleay St, Potts Point",
            rating: "1 Hat",
            price: "$$$",
            hours: "Open to 11pm",
            distance: "3 min walk",
            status: "Bar seats available now",
            statusTone: "positive",
            note: "Sleek white-tiled izakaya: kingfish sashimi, hibachi skewers, eggplant miso.",
            tags: ["Walkable", "Japanese"],
            photos: [{ fileId: "photo-chochosan", caption: "Cho Cho San" }],
          },
          {
            id: "apollo",
            name: "The Apollo",
            lat: -33.8719,
            lng: 151.2248,
            category: "food",
            area: "Potts Point",
            address: "44 Macleay St, Potts Point",
            rating: "4.7★",
            price: "$$$",
            hours: "Open to 11pm",
            distance: "4 min walk",
            status: "Walk-in bar · kitchen closes 10pm",
            statusTone: "warning",
            note: "Lively Greek taverna: saganaki with honey & oregano, taramasalata, slow-cooked lamb.",
            tags: ["Walkable", "Greek"],
            photos: [{ fileId: "photo-apollo", caption: "The Apollo" }],
          },
          {
            id: "elevenbarrack",
            name: "Eleven Barrack",
            lat: -33.8673,
            lng: 151.2063,
            category: "food",
            area: "CBD",
            address: "11 Barrack St, Sydney",
            rating: "2 Hats",
            price: "$$$$",
            hours: "Open to 11pm",
            distance: "8 min Uber",
            status: "Live tables at 21:30, 21:45 on SevenRooms",
            statusTone: "positive",
            note: "Grand dining room in a former bank with silver pots of béarnaise and a deep wine list.",
            tags: ["Short Uber", "Bookable"],
            bookingUrl: "https://www.sevenrooms.com/",
          },
          {
            id: "vincenzos",
            name: "Vin-Cenzo's",
            lat: -33.8777,
            lng: 151.2156,
            category: "food",
            area: "Darlinghurst",
            address: "Liverpool St, Darlinghurst",
            rating: "2 Hats",
            price: "$$$",
            hours: "Open to midnight",
            distance: "12 min walk",
            status: "Counter seating walk-in",
            statusTone: "positive",
            note: "Critics' favourite Italian: chicken & mortadella agnolotti in brodo, scampi, cellar list.",
            tags: ["Walkable", "Italian", "Walk-in"],
          },
        ],
      }),
    },
  ],
  [
    "map-ferry",
    {
      type: MAP_VIEW_TYPE,
      body: JSON.stringify({
        version: 1,
        title: "Before the 15:15 ferry",
        subtitle: "Beach walk, vineyard, then back to the port",
        mode: "itinerary",
        route: true,
        days: [{ id: "today", label: "Today" }],
        places: [
          {
            id: "beach",
            name: "East Shelly Beach",
            lat: -42.5697,
            lng: 147.8956,
            category: "sight",
            area: "Orford",
            day: "today",
            order: 1,
            time: "12:05",
            duration: "1 hour",
          },
          {
            id: "vineyard",
            name: "Darlington Vineyard",
            lat: -42.5482,
            lng: 147.8812,
            category: "drink",
            area: "Orford",
            day: "today",
            order: 2,
            time: "13:15",
            duration: "1 hour",
          },
          {
            id: "van",
            name: "The Fish Van",
            lat: -42.5096,
            lng: 147.9145,
            category: "food",
            area: "Triabunna",
            day: "today",
            order: 3,
            time: "14:25",
          },
        ],
      }),
    },
  ],
  [
    "map-sydney-itinerary",
    {
      type: MAP_VIEW_TYPE,
      body: JSON.stringify({
        version: 1,
        title: "Two Days in Sydney",
        subtitle: "Coastal walk, harbour ferry & Surry Hills dining",
        mode: "itinerary",
        route: true,
        pickPrompt: "Update stops",
        anchor: { name: "Circular Quay Station", lat: -33.8612, lng: 151.2108, note: "Base" },
        days: [
          { id: "mon", label: "Mon 28", summary: "Bondi to Bronte coastal walk & Paddington" },
          { id: "tue", label: "Tue 29", summary: "Art Gallery, harbour ferry & Kiln rooftop" },
        ],
        places: [
          {
            id: "icebergs",
            name: "Bondi Icebergs Pool",
            lat: -33.8951,
            lng: 151.2744,
            category: "sight",
            area: "Bondi",
            day: "mon",
            order: 1,
            time: "09:00",
            duration: "1.5 hr",
            status: "Open 6am–6:30pm · A$10 entry",
            statusTone: "positive",
            note: "Ocean lap pool + sauna right above the surf before starting the cliff walk.",
          },
          {
            id: "bronte",
            name: "Bronte Baths & Coastal Walk",
            lat: -33.9038,
            lng: 151.2683,
            category: "activity",
            area: "Bronte",
            day: "mon",
            order: 2,
            time: "10:45",
            duration: "1 hr",
            travel: "35 min cliffside walk from Bondi",
            note: "Dramatic sandstone headlands past Tamarama down to Bronte rock pool.",
          },
          {
            id: "seans",
            name: "Sean's Panaroma",
            lat: -33.8906,
            lng: 151.2815,
            category: "food",
            area: "North Bondi",
            day: "mon",
            order: 3,
            time: "12:30",
            duration: "1.5 hr",
            travel: "10 min Uber back to North Bondi",
            rating: "1 Hat · 4.8★",
            price: "$$$",
            status: "Lunch table held for 2",
            statusTone: "positive",
            booked: true,
            note: "Iconic farm-to-table beachside dining room overlooking Bondi.",
          },
          {
            id: "agnsw",
            name: "Art Gallery of NSW (Sydney Modern)",
            lat: -33.8688,
            lng: 151.2174,
            category: "sight",
            area: "The Domain",
            day: "tue",
            order: 1,
            time: "10:30",
            duration: "2 hr",
            travel: "12 min walk through Woolloomooloo",
            note: "SANAA-designed glass pavilions and the subterranean Tank gallery.",
          },
          {
            id: "kiln",
            name: "Kiln at Ace Hotel",
            lat: -33.8782,
            lng: 151.2116,
            category: "food",
            area: "Surry Hills",
            day: "tue",
            order: 2,
            time: "19:30",
            duration: "2 hr",
            travel: "15 min walk or 5 min Uber",
            rating: "1 Hat",
            price: "$$$",
            status: "Confirmed #7GC2YKAH · à la carte",
            statusTone: "positive",
            booked: true,
            note: "Level 18 wood-fired kitchen and terrace overlooking Surry Hills.",
            bookingUrl: "https://www.sevenrooms.com/explore/kiln/",
          },
        ],
      }),
    },
  ],
]);

const ROUTE = `Fly into Sydney and out of Cairns, with **five stops** and no long drive on a travel day.

- **Mon 4, Sydney:** Walk Bondi to Coogee before it gets hot, then take the ferry to Watsons Bay for a late lunch.
- **Thu 7, Byron Bay:** Three nights. Whales pass the lighthouse until about 9 in the morning.
- **Sun 10, Noosa:** Stay near the national park, so that the coast track starts at your door.
- **Wed 13, Airlie Beach:** Sail the Whitsundays on Thursday; Friday is a spare day in case of wind.
- **Sat 16, Port Douglas:** Reef on Sunday, rainforest on Monday, and home from Cairns on Tuesday.

**If you only have ten days:** cut Noosa, not the Whitsundays.

**Swap to consider:** Lady Elliot Island instead of Airlie Beach, if you prefer turtles to sailing.

**Chose for you:** Flights between the coasts instead of a hire car, which saves two days of driving.

**Checked:** Fares for two on 4 and 19 January, and that the lodge in Port Douglas has rooms.

**Not checked:** Whether the reef boat runs on Sunday. The office opens at 9.

**Left open:** The hotel in Sydney. I sent three to pick from.

**What it costs**

About $3,900 for two without food.`;

const BRIEF = `Find out which old browsers lose the list when the connection drops, and fix the page for them.

**What we know**

- Chrome 120 and Safari 17 keep it.
- \`src/offline.ts\` writes to the cache only once the page is idle, which some browsers never report.

**How to test**

1. Open the page, wait for the list, then switch the network off.
2. Reload. The list should be there, with "Showing the last saved list" above it.
3. Switch the network on again and check that what you wrote meanwhile went out.

Tell me per browser what you saw. I go on with the unit tests, so leave \`test/offline\` to me.`;

function chatOf({ id, owner, task, updatedAt, activity, needsYou }) {
  const start = updatedAt - 6 * MINUTE;
  if (id === "trip") {
    return [
      said(1, task, start),
      answered(
        2,
        "Two weeks is enough for the whole coast. **Do you want to drive?**",
        start + MINUTE,
      ),
      said(3, "rather not. beaches, a bit of reef, nothing touristy", start + 2 * MINUTE),
      answered(4, ROUTE, updatedAt),
    ];
  }
  if (id === "letters") {
    const at = updatedAt - 6 * MINUTE;
    return [
      said(1, task, at - 3 * HOUR),
      answered(
        2,
        "Three archives answered this morning. The national library says volumes 1984 and 2041 are not photographed and that it does not search inside volumes; it named three ways on: order copies, go to the reading room, or ask the students' search society.\n\nNothing is needed from you now.\n\n**Left open:** whether to go after volumes 1984 and 2041 by paid copies, a visit or the students' society, after 6 January.",
        at - 2 * HOUR,
      ),
      said(
        3,
        "wait yeah have subagents do this, we should basically keep anything where we are going to need to liaise with people moving",
        at,
      ),
      ...[0, 1, 2].flatMap((child) => [
        calls(4 + child * 2, `a${child}`, "agent_start", { name: `Liaison ${child}` }, at),
        results(
          5 + child * 2,
          `a${child}`,
          "agent_start",
          `Started child agent letters-${child}.`,
          at,
        ),
      ]),
      answered(
        10,
        "On it. Three agents are drafting what can go now, and the January letters are back on their days.\n\nNothing needed from you yet.\n\n**Left open:** Sending what is ready once the agents return.",
        at + MINUTE,
      ),
      said(
        11,
        'Child agent "Liaison · The national library" (letters-1) finished operation start:letters:a1:\n\nThe society\'s transcription service is closed for now, so writing to it directly is the way to ask. A letter is ready to send; nothing was sent and no fee agreed.',
        updatedAt,
        { source: "child_result", author: "letters-1" },
      ),
      calls(
        12,
        "send-letter",
        "gmail__send_message",
        { to: ["search@students.example.org"], subject: "Finding two files in the reading room" },
        updatedAt,
      ),
    ];
  }
  if (id === "ferry") {
    const wake = { source: "schedule", author: "Schedule" };
    return [
      said(1, task, updatedAt - 7.5 * HOUR),
      calls(2, "map", "ui", { kind: "map" }, updatedAt - 7.5 * HOUR),
      results(
        3,
        "map",
        "ui",
        sentAs("map-ferry", "ferry.map.json", MAP_VIEW_TYPE),
        updatedAt - 7.5 * HOUR,
      ),
      answered(
        4,
        "Go to Orford, about 14 minutes away. The stops are on the map above.",
        updatedAt - 7.5 * HOUR,
      ),
      said(5, "has the restaurant replied about 19:30 yet?", updatedAt - 6.5 * HOUR),
      answered(6, "Not yet. I'd ring them now.", updatedAt - 6.5 * HOUR),
      said(
        7,
        "we are not going to make it at 8, the ferry back came late. we are prob looking closer to 9pm",
        updatedAt - 31 * MINUTE,
      ),
      answered(8, "I've emailed them that you'll be closer to 21:00.", updatedAt - 30 * MINUTE),
      said(9, "Look for their reply.", updatedAt - MINUTE, wake),
      answered(
        10,
        "**The restaurant said yes to 21:00:** “Come at 9 and we will make something work.” There's no need to ring them.\n\n**Tonight**\n- **About 19:45:** reach the hotel, with nearly an hour to change\n- **20:40:** taxi to the pier, or leave then on foot\n- **21:30 and midnight:** fireworks over the waterfront",
        updatedAt,
      ),
    ];
  }
  if (id === "choice") {
    return [
      said(1, task, start),
      answered(
        2,
        "Inter, Literata and Newsreader all fit the page. I'd take **Literata**, as Inter gets hard to read in the small headings.\n\n**Left open:** the old font still loads on two pages, about 90 KB each.\n\nWhich of the three do you want?",
        updatedAt,
      ),
    ];
  }
  if (id === "sydney-dinner" || id === "sydney-itinerary") {
    const fileId = id === "sydney-dinner" ? "map-sydney-dinner" : "map-sydney-itinerary";
    const bytes = PREVIEW_FILES.get(fileId)?.body.length ?? 0;
    const earlier =
      id === "sydney-dinner"
        ? [
            {
              id: 2,
              role: "assistant",
              parts: [
                { type: "tool_call", callId: "m0", name: "ui", arguments: { kind: "map", id } },
              ],
              at: start + 5000,
            },
            {
              id: 3,
              role: "tool",
              parts: [
                {
                  type: "tool_result",
                  callId: "m0",
                  name: "ui",
                  text: `Uploaded file "${id}.map.json" (${PREVIEW_FILES.get("map-sydney-dinner-v1")?.body.length ?? 0} bytes, ${MAP_VIEW_TYPE}). fileId=map-sydney-dinner-v1`,
                  isError: false,
                  durationMs: 90,
                },
              ],
              at: start + 6000,
            },
            answered(
              4,
              "Started with O'denbar UMAMI right up the street — checking 5 more spots open late.",
              start + 8000,
            ),
            said(5, "Add the French wine bar and a couple of other options nearby.", start + 9000, {
              author: owner ?? "ada",
            }),
          ]
        : [];
    const offset = earlier.length;
    return [
      said(1, task, start, { author: owner ?? "ada" }),
      ...earlier,
      {
        id: 2 + offset,
        role: "assistant",
        parts: [
          {
            type: "tool_call",
            callId: "m1",
            name: "ui",
            arguments: { kind: "map", id, data: "{...}" },
          },
        ],
        at: start + 10_000,
      },
      {
        id: 3 + offset,
        role: "tool",
        parts: [
          {
            type: "tool_result",
            callId: "m1",
            name: "ui",
            text: `Uploaded file "${id}.map.json" (${bytes} bytes, ${MAP_VIEW_TYPE}). fileId=${fileId}`,
            isError: false,
            durationMs: 120,
          },
        ],
        at: start + 11_000,
      },
      answered(
        4 + offset,
        id === "sydney-dinner"
          ? "**O'denbar UMAMI** is a 2-minute walk up Macleay St with happy hour until 10pm; **La Buvette** and **Cho Cho San** are right next door if you want French wine or izakaya instead."
          : "Mapped **Mon 28** (Bondi coastal walk → Sean's lunch) and **Tue 29** (Sydney Modern → **Kiln** at 19:30). Tap any stop to inspect or shortlist changes.",
        updatedAt,
      ),
    ];
  }
  if (id === "radar-filters") {
    const entries = [said(1, task, start - 20 * MINUTE, { author: owner ?? "ada" })];
    let nextId = 2;
    for (let step = 0; step < 6; step += 1) {
      const callId = `r1-${step}`;
      entries.push(
        {
          id: nextId++,
          role: "assistant",
          parts: [
            {
              type: "tool_call",
              callId,
              name: "read",
              arguments: { path: `src/radar-${step}.ts` },
            },
          ],
          at: start - 19 * MINUTE + step * 5000,
        },
        {
          id: nextId++,
          role: "tool",
          parts: [
            {
              type: "tool_result",
              callId,
              name: "read",
              text: `export const station${step} = true;`,
              isError: false,
              durationMs: 40,
            },
          ],
          at: start - 19 * MINUTE + step * 5000 + 1000,
        },
      );
    }
    entries.push(
      answered(
        nextId++,
        "Built the interactive radar map view with live rainfall intensity, station popups, and region filters for coastal and inland towns.",
        start - 12 * MINUTE,
      ),
      said(
        nextId++,
        "Also add a 5 / 10 / 20 minute storm-arrival filter from each station and cluster nearby pins on narrow phone screens so labels never overlap when zoomed out.",
        start - 8 * MINUTE,
        { author: owner ?? "ada" },
      ),
    );
    for (let step = 0; step < 30; step += 1) {
      const callId = `r2-${step}`;
      entries.push(
        {
          id: nextId++,
          role: "assistant",
          parts: [
            {
              type: "tool_call",
              callId,
              name: step % 3 === 0 ? "edit" : "read",
              arguments: { path: `web/radar/layer-${step}.ts` },
            },
          ],
          at: start - 7 * MINUTE + step * 5000,
        },
        {
          id: nextId++,
          role: "tool",
          parts: [
            {
              type: "tool_result",
              callId,
              name: step % 3 === 0 ? "edit" : "read",
              text: step % 3 === 0 ? "Edited." : `export const layer${step} = {};`,
              isError: false,
              durationMs: 55,
            },
          ],
          at: start - 7 * MINUTE + step * 5000 + 1000,
        },
      );
    }
    entries.push(
      answered(
        nextId,
        "Added the **5 / 10 / 20 minute** storm-arrival filter and clustered nearby station pins on narrow phone screens so labels stay readable when zoomed out.\n\n**Checked:**\n- Zoomed from country to neighbourhood level at 390px width with zero overlapping labels.\n- Verified filter chip counts match active stations.",
        updatedAt,
      ),
    );
    return entries;
  }
  if (id === "parish") {
    const showed = (at, type, name) => [
      {
        id: at,
        role: "assistant",
        parts: [{ type: "tool_call", callId: `v${at}`, name: "ui", arguments: { kind: "file" } }],
        at: start + at * 10_000,
      },
      {
        id: at + 1,
        role: "tool",
        parts: [
          {
            type: "tool_result",
            callId: `v${at}`,
            name: "ui",
            text: `Uploaded file "${name}.json" (900 bytes, ${type}). fileId=${name}`,
            isError: false,
            durationMs: 90,
          },
        ],
        at: start + at * 10_000 + 5000,
      },
    ];
    return [
      said(1, "find who the Harrises of Wells were before 1841", start),
      ...showed(2, FILE_VIEW_TYPE, "shown-notes"),
      ...showed(4, FILE_VIEW_TYPE, "shown-changes"),
      ...showed(6, FILE_VIEW_TYPE, "shown-code"),
      ...showed(8, DESKTOP_VIEW_TYPE, "shown-desktop"),
      ...[
        [10, "What we know so far.md", "text/markdown", "sent-notes"],
        [12, "Harris family tree.pdf", "application/pdf", "sent-tree"],
      ].map(([at, name, type, file]) => ({
        id: at,
        role: "tool",
        parts: [
          {
            type: "tool_result",
            callId: `v${at}`,
            name: "send_file",
            text: `Uploaded file "${name}" (${PREVIEW_FILES.get(file).body.length} bytes, ${type}). fileId=${file}`,
            isError: false,
            durationMs: 90,
          },
        ],
        at: start + at * 10_000,
      })),
      answered(
        14,
        `Two baptisms fit, and the third needs the county archive. **Sign in to it on my desktop** and I go on from there.

The settlement papers say it in one line:

> James Harris, cordwainer, son of William, now of this parish with his wife Ann.

What speaks for each baptism:

- **Wells, 1807:** the father is William, as in the papers
  - The mother is Mary, who married him in 1798
  - The clerk wrote the trade beside the name

  - The page is torn below the date
- **Wookey, 1809:** the father is John, and this James was buried the same year
- **Cheddar, 1811:** only the index is online

1. Read the page in the county archive
2. Compare the hand with the marriage of 1798

\`\`\`sh
rg --ignore-case "harris|harries|harys" registers/wells-st-cuthbert-1798-1812.txt
\`\`\`

The years fit if the gap between two children is at most
$$
g = 1811 - 1806
$$
and the chance that both are his is $$p = 0.1$$ or less.

How well each model read the registers:

| Reader | Index entries found | Fathers matching | Stands alone on a name or date | Cost per page (API price, with agents) |
| --- | --- | --- | --- | --- |
| Opus 5.5 | 95% | 97% | 2.0% | about $0.20 |
| Sonnet 5.5 | 92% | 88% | 4.9% | about $0.07 |
| Haiku 5.5 | 81% | 79% | 9.4% | about $0.01 |`,
        updatedAt,
      ),
    ];
  }
  if (id === "child") {
    return [
      said(1, `[source=agent author=works requester=works]\n\n${BRIEF}`, start, {
        source: "agent",
        author: "works",
      }),
      ...chatOf({ task, updatedAt, activity }).slice(1, 3),
      answered(4, "Samsung Internet is the only one left that loses the list.", start + 3 * MINUTE),
      said(
        5,
        `[source=agent author=Try Safari 15 requester=reader-0]\n\nSafari 15 is done. Both **main** and \`release\` are at 147320d3b88e5db32c29aa3572a2445d296a992c, so it's your turn now.`,
        start + 4 * MINUTE,
        { source: "agent", author: "Try Safari 15" },
      ),
      answered(6, "Thanks. I take it from there.", start + 5 * MINUTE),
      said(
        7,
        "[source=agent author=Try Firefox ESR requester=reader-1]\n\nFirefox ESR keeps the list too.",
        start + 6 * MINUTE,
        { source: "agent", author: "Try Firefox ESR" },
      ),
      answered(8, "👍", start + 6 * MINUTE),
    ];
  }
  if (id === "patches") {
    return [
      ...chatOf({ task, updatedAt: updatedAt - HOUR, activity }),
      said(
        5,
        `[source=agent author=Scheduled page requester=works]\n\nAda agreed that repeating jobs without a name should get one, so that her Scheduled page says what they are. Yours is the one every 30 minutes with a script ("Read what GitHub says about weather-app…"). A schedule can't be renamed, so add it again with the same interval, script, \`script_minutes\` and message, and a name.\n\nThen stop the old one, and tell me the name and the new id.`,
        updatedAt - 2 * MINUTE,
        { source: "agent", author: "Scheduled page" },
      ),
      ...chatOf({ task, updatedAt: updatedAt - MINUTE, activity })
        .slice(1, 3)
        .map((entry, index) => ({ ...entry, id: 6 + index })),
      answered(
        8,
        "**Watch for weather-app security patches** — `05f8ffce`. Verified the replacement and stopped the old schedule. The script, instructions and 30-minute interval are unchanged.",
        updatedAt,
      ),
    ];
  }
  if (id === "theirs-prompt") {
    const envelope = "[source=user author=ada requester=ada]\n\n";
    return [
      said(1, "Find a place for the offsite in May, 12 people, near Lisbon.", start - HOUR, {
        author: "grace",
      }),
      answered(2, "Three venues fit. Ericeira is the cheapest, Sintra the closest.", start),
      said(3, `${envelope}Sintra, please: half of us fly in that morning.`, start + MINUTE),
      answered(4, "Sintra it is. I asked them for a price for 12 people.", updatedAt),
    ];
  }
  if (id === "films") {
    const sized = (name) => `${sentAs(`film-${name}`, `${name}.mp4`, "video/mp4")} 402×874 px`;
    return [
      said(1, "The keyboard covers the message box when I type.", start, {
        files: [
          {
            id: "film-before",
            name: "ScreenRecording.mp4",
            contentType: "video/mp4",
            size: 25_596,
          },
        ],
      }),
      calls(2, "sent", "send_file", { path: "after.mp4" }, start + 2 * MINUTE),
      results(
        3,
        "sent",
        "send_file",
        `${sized("after")}\nBefore it: ${sized("before")}\nShown before and after: Typing a message on an iPhone`,
        start + 2 * MINUTE,
      ),
      answered(4, "The box now stays above the keyboard while you type.", updatedAt),
    ];
  }
  if (id === "merged") {
    const steps = Array.from({ length: 30 }, (_, step) => [
      calls(8 + step * 2, `look-${step}`, "bash", { command: "npm test" }, start + 3 * MINUTE),
      results(9 + step * 2, `look-${step}`, "bash", "212 passed", start + 3 * MINUTE),
    ]).flat();
    return [
      said(
        1,
        "the charts are blinding at night, can they follow the phone’s dark mode like the rest of the app? also the legend is hard to read",
        start,
        { files: [drawn("charts-light", "IMG_1852.jpg")] },
      ),
      answered(2, "I’ll look at where the charts take their colours from.", start + 1000),
      calls(3, "sent", "send_file", { path: "after.png" }, start + 2 * MINUTE),
      results(
        4,
        "sent",
        "send_file",
        `${sentAs("charts-dark", "after.svg")}\nBefore it: ${sentAs("charts-light", "before.svg")}\nShown before and after: The week’s rain, at night`,
        start + 2 * MINUTE,
      ),
      ...steps,
      answered(70, HANDED, updatedAt - 2 * MINUTE),
      said(
        71,
        "[source=agent author=Faster start-up requester=ada]\n\nIs main free? I’d like to release next.",
        updatedAt - MINUTE,
        { source: "agent", author: "Faster start-up" },
      ),
      answered(72, "Yes, main is free: my release is out. Nothing of mine is waiting.", updatedAt),
    ];
  }
  if (id === "waits") {
    return [
      said(1, task, start - 2 * HOUR),
      answered(2, REPORT, start - 2 * HOUR + MINUTE),
      said(3, "Start with the images, then.", start - HOUR),
      answered(
        4,
        "waits-1 is building them now: one image for each station, with a small layer of its own changes on top. I'll tell you once the first one is ready.",
        start - HOUR + MINUTE,
      ),
      said(5, "ok and there was a separate point on tests right?", start),
      calls(6, "hours", "bash", { command: "node scripts/hours.ts --since 2026-12-26" }, start),
      results(7, "hours", "bash", "380 h, of which tests 150 h", start + MINUTE),
      answered(8, WAITS, updatedAt),
    ];
  }
  if (id === "machines") {
    return [
      said(1, "can we prove whether our proxy causes the slow downloads?", start),
      answered(
        2,
        "Proven: our relay causes the slow downloads, not E2B or Sailbox. On the same E2B machine, the same file downloads about 24 times faster without it. The chart is above. Two of my questions from before are still open, about your Hugging Face token and bigger machines.",
        updatedAt,
      ),
    ];
  }
  if (id === "pushed") {
    return [
      said(
        1,
        "Which way shall the week be drawn?\n→ Bars, but make the days easier to tell apart",
        start,
      ),
      calls(2, "page", "send_file", { path: "week.html" }, start + MINUTE),
      results(3, "page", "send_file", sentAs("forecast-page", "week.html", "text/html"), start),
      answered(
        4,
        "The bars are in the page above, with more room between the days. The new tiles load in half the time.",
        updatedAt,
      ),
    ];
  }
  if (id === "devloop") {
    return [
      said(
        1,
        "Make the end-to-end tests run from a cloud agent's own sandbox, and tell me what is left.",
        start - 3 * HOUR,
      ),
      answered(
        2,
        "I'll start with the WebSocket failures, then the lock errors.",
        start - 3 * HOUR + MINUTE,
      ),
      said(3, "Good. Keep the Mac out of it.", start - 2 * HOUR),
      ...chatOf({ task, updatedAt, activity })
        .slice(1, 3)
        .map((entry, index) => ({ ...entry, id: 4 + index })),
      { ...answered(6, REPORT, updatedAt), context: 477_300 },
    ];
  }
  if (id === "pull") {
    return [
      said(1, task, start),
      ...stepsOfWork(2, start),
      answered(
        8,
        "The app opens in **0.9 s** instead of 2.4 s on a slow phone. Charts and the radar map now load when somebody opens them, which took 840 KB off the first load.\n\nIt is in pull request 41, with all 95 tests passing.",
        updatedAt,
      ),
    ];
  }
  if (id === "century") {
    const started = READERS.filter((one) => one.parentId === id).slice(0, 14);
    return [
      said(1, task, start),
      ...started.flatMap(({ name, requestId }, at) => {
        const callId = requestId.split(":").at(-1);
        return [
          calls(2 + at * 2, callId, "agent_start", { name, task: name }, start + MINUTE),
          results(3 + at * 2, callId, "agent_start", "Started child agent", start + MINUTE),
        ];
      }),
      answered(40, "I handed out the next towns. Each reads its scans by itself.", updatedAt),
    ];
  }
  if (id === "works") {
    const started = agents.filter((one) => one.parentId === id);
    return [
      said(1, task, start),
      {
        id: 2,
        role: "assistant",
        parts: started.map((one, at) => ({
          type: "tool_call",
          callId: `s${at}`,
          name: "agent_start",
          arguments: { name: one.name, task: one.task },
        })),
        at: start + MINUTE,
      },
      {
        id: 3,
        role: "tool",
        parts: started.map((one, at) => ({
          type: "tool_result",
          callId: `s${at}`,
          name: "agent_start",
          text: `Started child agent ${one.id}`,
          isError: false,
        })),
        at: start + MINUTE,
      },
      answered(
        4,
        "I started an agent for each old browser, and one to read how the page is cached. I go on with the tests meanwhile.",
        start + 2 * MINUTE,
      ),
      said(
        5,
        'Child agent "Try Safari 15" (reader-0) finished operation start:works:s1:\n\nOffline mode works in Safari 15: the page opens without a connection and sends what was written once it is back.',
        updatedAt - MINUTE,
        { source: "child_result" },
      ),
      ...stepsOfWork(6, updatedAt - 9 * MINUTE),
      {
        id: 12,
        role: "assistant",
        parts: [
          {
            type: "tool_call",
            callId: "long-test",
            name: "bash",
            arguments: {
              command: "npm test -- --run src/offline 2>&1 | tail -40",
              doing: "Running the offline tests",
            },
          },
        ],
        at: updatedAt,
      },
    ];
  }
  const asks =
    needsYou === "question" ? "\n\nShall I open a pull request for it?" : `\n\n${activity ?? ""}.`;
  return [
    said(1, task, start, { author: owner ?? "ada" }),
    {
      id: 2,
      role: "assistant",
      parts: [
        {
          type: "tool_call",
          callId: "c1",
          name: "bash",
          arguments: { command: "npm test\nnpm run check" },
        },
        { type: "tool_call", callId: "c2", name: "edit", arguments: { path: "src/alerts.ts" } },
      ],
      at: start + MINUTE,
    },
    {
      id: 3,
      role: "tool",
      parts: [
        {
          type: "tool_result",
          callId: "c1",
          name: "bash",
          text: "42 passed",
          isError: false,
          durationMs: 8100,
        },
        { type: "tool_result", callId: "c2", name: "edit", text: "Edited.", isError: false },
      ],
      at: start + 2 * MINUTE,
    },
    answered(
      4,
      `The work is done and all **42 tests** pass. I changed how the forecast is read, so an alert now comes an hour before the rain instead of with it.${asks}`,
      updatedAt,
    ),
  ];
}

const chats = new Map();
/** A command of "Offline mode" that has long been silent. */
const LONG_TEST = {
  callId: "long-test",
  name: "bash",
  status: "running",
  output: "✓ keeps the last list (212 ms)\n✓ sends what waited (1.4 s)\n",
  startedAt: now - 7 * MINUTE,
  printedAt: now - 4 * MINUTE,
};
const readers = new Map();
const queuedByAgent = new Map([
  [
    "letters",
    [
      {
        source: "child_result",
        author: "letters-0",
        text: '[source=child_result author=letters-0 requester=ada]\n\nChild agent "Liaison · The county library" (letters-0) finished operation start:letters:a0:\n\nBoth letters are drafted, with their translations. Nothing was sent.',
      },
      {
        source: "child_result",
        author: "letters-2",
        text: '[source=child_result author=letters-2 requester=ada]\n\nChild agent "Liaison · Letters not yet sent" (letters-2) finished operation start:letters:a2:\n\nThree letters can go now. The others wait for a reply or a reopening.',
      },
      {
        source: "schedule",
        author: "Schedule",
        text: "[source=schedule author=Schedule requester=ada]\n\nOne-off afternoon check for the update the library expected to be able to make on 31 Dec (the daily check runs in the morning). Read notes/letters/library.md and notes/deep/birthday-books.md; search the main mailbox for new replies from the library (ticket 10118868), include a fresh thread, compare .git/mail-state.json. The message of 29 Dec, 1a2c267daa0b1471, is known. If a new reply of substance exists, verify papers and any attached evidence, update the private notes, add only the new processed ID (do not move the full-scan watermark), push to main as appropriate, and tell Ada what the reply means. If nothing new, NO_REPLY. This is a check only, not a reminder or an order.",
      },
    ].map((message, at) => ({ id: 800 + at, steer: false, ...message })),
  ],
  [
    "child",
    [
      {
        source: "webhook",
        author: "GitHub",
        text: `[source=webhook author=GitHub requester=ada]\n\nhttps://github.com/${APP}/commit/dabf893c1a0c0de5f2b7a9d3e8c6f1a0b4d2e7c9: No check has started on dabf893 in 10 minutes, so there seem to be none to wait for. You are no longer watching it.`,
      },
      {
        source: "child_result",
        author: "reader-1",
        text: '[source=child_result author=reader-1 requester=ada]\n\nChild agent "Try Firefox ESR" (reader-1) finished operation msg:child:call_0ace1c99e2244971b9152174def5b78a|fc_0b1ff2c2293b8dfb016b32dbb15b4887d29a1f92809be858c4:\n\nStopped retry `2465d728`. The rollout is on hold; `dabf893` was not deployed.',
      },
      {
        source: "agent",
        author: "Offline mode",
        text: "[source=agent author=Offline mode requester=works]\n\nLeave **Samsung Internet** for last, please.",
      },
    ].map((message, at) => ({ id: 900 + at, steer: false, ...message })),
  ],
]);
let nextQueuedId = 1;
const many = Number(process.env.PREVIEW_MANY ?? 0);
/** As in a list of its owner's: a third is archived, and most others were started by a few that hand out work. */
if (many > 0) {
  agents.push(agent("long", "A long chat", 2 * MINUTE, { repo: APP }));
  for (let at = 0; agents.length < many; at++) {
    const name = `${TOWNS[at % TOWNS.length]} ${at}`;
    agents.push(
      agent(`many-${at}`, name, (at + 1) * 7 * MINUTE, {
        activity: FOUND[at % FOUND.length],
        ...(at % 12 !== 0 && { parentId: `many-${at - (at % 60)}`, requestId: `start:many:${at}` }),
        ...(at < 34 && { status: "running" }),
        ...(at >= 34 && at % 3 === 1 && { archivedAt: now - at * MINUTE }),
      }),
    );
  }
}
const listChanges = new ListChanges();
const lastRows = new Map();
let lastApprovals;
let approvalsVersion = 0;
function listSince(since) {
  const rows = new Map(agents.map((one) => [one.id, withEnd(one)]));
  for (const [id, row] of rows) {
    const now = JSON.stringify(row);
    if (lastRows.get(id) !== now) {
      listChanges.change(id);
      lastRows.set(id, now);
    }
  }
  for (const id of lastRows.keys()) {
    if (!rows.has(id)) {
      listChanges.change(id);
      lastRows.delete(id);
    }
  }
  const pending = JSON.stringify(approvals);
  if (pending !== lastApprovals) {
    approvalsVersion++;
    lastApprovals = pending;
  }
  const [from, approvalsAt] = since?.split("/") ?? [];
  const { cursor, ids } = listChanges.since(from);
  const removed = ids?.filter((id) => !rows.has(id));
  return {
    cursor: `${cursor}/${approvalsVersion}`,
    ...(ids !== undefined && { delta: true }),
    ...(removed?.length && { removed }),
    agents: ids === undefined ? [...rows.values()] : ids.flatMap((id) => rows.get(id) ?? []),
    ...((ids === undefined || String(approvalsVersion) !== approvalsAt) && {
      approvals: withViews(approvals),
    }),
  };
}
let timesRead = 0;
const goOn = () => {
  timesRead += 1;
  for (const one of agents) {
    if (one.id.startsWith("many-") && one.status === "running") {
      Object.assign(one, { updatedAt: Date.now(), activity: `Reading page ${timesRead}` });
    }
  }
};
/** A few hundred steps with answers between them, as after a day's work. */
const longChat = (at) =>
  Array.from({ length: 60 }, (_, turn) => [
    said(0, `And what about ${TOWNS[turn % TOWNS.length]}?`, at),
    ...[0, 1, 2, 3].flatMap((step) => [
      calls(0, `long-${turn}-${step}`, "bash", { command: `rg -n rain logs/${turn}-${step}` }, at),
      results(0, `long-${turn}-${step}`, "bash", "14 mm at noon\n".repeat(30), at),
    ]),
    answered(0, REPORT, at),
  ])
    .flat()
    .map((entry, index) => ({ ...entry, id: index + 1 }));

const withEnd = (one) => ({
  ...one,
  ...(one.status !== "running" && { saidThrough: entriesOf(one).at(-1)?.id ?? 0 }),
});
let longAnswer;
const live = (id) => {
  const one = agents.find((agent) => agent.id === id);
  return {
    busy: one?.status === "running" || one?.status === "waiting_approval",
    ...(one?.status === "failed" && { failure: { reason: "error", detail: one.activity } }),
    partial: id === "long" && longAnswer !== undefined ? [{ type: "text", text: longAnswer }] : [],
    tools: id === "works" && one?.status === "running" ? [LONG_TEST] : [],
    queued: queuedByAgent.get(id) ?? [],
    compacting: false,
    model: one?.model ?? "anthropic/claude-opus-5-5",
    thinking: one?.thinking ?? "medium",
    speed: one?.speed,
  };
};
const entriesOf = (one) => {
  if (!chats.has(one.id)) {
    chats.set(one.id, one.id === "long" ? longChat(one.updatedAt) : chatOf(one));
  }
  return chats.get(one.id);
};
const tell = (id, event) => {
  for (const response of readers.get(id) ?? []) {
    response.write(`data: ${JSON.stringify(event)}\n\n`);
  }
};
function add(one, make) {
  const entries = entriesOf(one);
  const entry = make((entries.at(-1)?.id ?? 0) + 1);
  entries.push(entry);
  one.updatedAt = Date.now();
  tell(one.id, { type: "update", entries: briefly([entry]), live: live(one.id) });
}

const replies = new Map();
function stopWork(one, status) {
  const { id } = one;
  const running = live(id).busy;
  if (id === "long") {
    longAnswer = undefined;
  }
  clearTimeout(replies.get(id));
  replies.delete(id);
  approvals = approvals.filter((ask) => ask.agentId !== id);
  if (one.pendingApprovals > 0) {
    one.needsYou = undefined;
  }
  Object.assign(one, { status, pendingApprovals: 0, activity: undefined });
  const dropped = queuedByAgent.get(id) ?? [];
  queuedByAgent.delete(id);
  for (const message of dropped) {
    add(one, (key) =>
      said(key, message.text, Date.now(), { source: "withdrawn", messageId: message.messageId }),
    );
  }
  if (running) {
    add(one, (key) => said(key, "Stopped", Date.now(), { source: "stopped" }));
  } else {
    tell(id, { type: "update", entries: [], live: live(id) });
  }
}

const BIT = 12;
const BIT_MS = 50;
function nextBit(one, text) {
  if (text !== undefined) {
    longAnswer += text;
    tell(one.id, { type: "update", append: [{ to: "partial", index: 0, text }] });
    return;
  }
  const whole = longAnswer;
  longAnswer = undefined;
  one.status = "idle";
  add(one, (id) => answered(id, whole, Date.now()));
}

function answerInBits(one, byHand) {
  longAnswer = "";
  tell(one.id, { type: "update", entries: [], live: live(one.id) });
  if (byHand) {
    return;
  }
  const whole = `${REPORT}\n\n`.repeat(2);
  const timer = setInterval(() => {
    const written = longAnswer.length;
    if (written < whole.length) {
      nextBit(one, whole.slice(written, written + BIT));
      return;
    }
    clearInterval(timer);
    nextBit(one);
  }, BIT_MS);
  replies.set(one.id, timer);
}

/** The agent works for three seconds, then asks something. */
function hear(one, text, { byHand = false, messageId } = {}) {
  Object.assign(one, {
    status: "running",
    activity: "Reading README.md",
    unread: false,
    needsYou: undefined,
    replies: undefined,
    archivedAt: undefined,
  });
  const envelope = one.access === undefined ? "" : "[source=user author=ada requester=ada]\n\n";
  add(one, (id) => said(id, `${envelope}${text}`, Date.now(), { messageId }));
  if (one.id === "long") {
    answerInBits(one, byHand);
    return;
  }
  replies.set(
    one.id,
    setTimeout(() => {
      replies.delete(one.id);
      Object.assign(one, {
        status: "idle",
        activity: "Asks whether to go on",
        ...(one.access === undefined && {
          unread: true,
          needsYou: "question",
          replies: ["Yes", "No"],
        }),
      });
      add(one, (id) => answered(id, "I looked into it. Shall I go on?", Date.now()));
    }, 3000),
  );
}

const PATCH = `@@ -1,4 +1,5 @@
 export function alertAt(rain) {
-  return rain.start;
+  const hour = 3_600_000;
+  return rain.start - hour;
 }`;
const CHANGES = {
  state: "saved",
  capturedAt: now - 4 * MINUTE,
  more: 0,
  repos: [
    {
      path: ".",
      branch: "rain-alerts",
      files: [
        { path: "src/alerts.ts", status: "modified", additions: 2, deletions: 1, patch: PATCH },
        { path: "src/alerts.test.ts", status: "added", additions: 23, deletions: 0, omitted: true },
        {
          path: "src/old-alerts.ts",
          status: "deleted",
          additions: 0,
          deletions: 14,
          omitted: true,
        },
      ],
    },
  ],
};
const FOUND_CSV = [
  "name,born,parish,source",
  ...Array.from(
    { length: 41 },
    (_, at) => `James Harris,${1781 + at},Wells St Cuthbert,register p. ${at + 3}`,
  ),
].join("\n");
const HARRISES = `---
title: What we know so far
---

# The Harrises of Wells

James Harris, a **cordwainer**, is in the 1841 census with his wife Ann and four children. The parish has him in \`St Cuthbert\` from 1833.

## His parents

- *Likely:* William Harris and Mary Look, married 1798 at St Cuthbert
- *Less likely:* John Harris of Wookey, whose James was buried in 1809

| Year | Who | Where |
| --- | --- | --- |
| 1798 | William and Mary marry | St Cuthbert |
| 1806 | A son, not named | Wookey |
| 1841 | James, 34, cordwainer | Wells |

## What is missing

1. The baptism itself, between 1806 and 1811
2. Whether the Marys of 1798 and 1814 are the same

> The settlement papers name his father once more, but not his trade.

${"The burial registers were kept by two clerks, and the second one left out ages. That makes the entries after 1819 harder to tell apart, so each is marked with how sure it is.\n\n".repeat(6)}`;
const previewFile = (name) => readFileSync(join(import.meta.dirname, "preview-files", name));
const TREE_PDF = previewFile("family.pdf");
const shownFile = (path, view) => ({
  type: FILE_VIEW_TYPE,
  body: JSON.stringify({ path, at: now - 6 * MINUTE, ...view }),
});
const textShown = (path, text) =>
  shownFile(path, { kind: "text", text, from: 1, lines: text.split("\n").length });
for (const [id, file] of [
  [
    "shown-page",
    previewPhoto(
      "#5b4a32",
      "#a98c5f",
      "Baptisms, 1812–1837",
      "The register of St Cuthbert, page 12",
    ),
  ],
  [
    "shown-notes",
    textShown(
      "notes/harris.md",
      `# The Harrises of Wells\n\nJames Harris, a **cordwainer**, is in the 1841 census with his wife Ann and four children.\n\n## His parents\n\n- *Likely:* William Harris and Mary Look, married 1798 at St Cuthbert\n- *Less likely:* John Harris of Wookey, whose James was buried in 1809\n\n## What is missing\n\n1. The baptism itself, between 1806 and 1811\n2. Whether the Marys of 1798 and 1814 are the same\n\n${"The settlement papers name his father once more, but not his trade.\n\n".repeat(6)}`,
    ),
  ],
  ["shown-code", textShown("families/found.csv", FOUND_CSV)],
  ["sent-notes", { type: "text/markdown", name: "What we know so far.md", body: HARRISES }],
  ["sent-tree", { type: "application/pdf", name: "Harris family tree.pdf", body: TREE_PDF }],
  [
    "sent-scan",
    { type: "application/pdf", name: "Register, page 12.pdf", body: previewFile("scan.pdf") },
  ],
  [
    "sent-letter",
    { type: "application/octet-stream", name: "Family.docx", body: previewFile("family.docx") },
  ],
  [
    "sent-costs",
    { type: "application/octet-stream", name: "Costs.xlsx", body: previewFile("costs.xlsx") },
  ],
  ["sent-zip", { type: "application/zip", name: "Records.zip", body: previewFile("records.zip") }],
  ["sent-found", { type: "text/csv", name: "Everyone found so far.csv", body: FOUND_CSV }],
  [
    "sent-readings",
    {
      type: "application/json",
      name: "readings.json",
      body: '{"town":"Wells","readings":[{"year":1806,"page":12},{"year":1811,"page":14}],"ticket":12345678901234567890}',
    },
  ],
  [
    "sent-script",
    {
      type: "text/plain",
      name: "count.py",
      body: "import csv\n\n# Everyone found, by parish\nwith open('found.csv') as file:\n    for row in csv.DictReader(file):\n        print(row['parish'], row['born'])\n",
    },
  ],
  ["sent-search", { type: "text/plain", name: "search.mjs", body: previewFile("search.mjs.txt") }],
  [
    "sent-patch",
    {
      type: "text/plain",
      name: "alerts.patch",
      body: `diff --git a/src/alerts.ts b/src/alerts.ts\nindex 3c1f2a8..9b7d410 100644\n--- a/src/alerts.ts\n+++ b/src/alerts.ts\n${PATCH}\n`,
    },
  ],
  [
    "shown-changes",
    shownFile("src/alerts.ts", {
      kind: "changes",
      status: "modified",
      additions: 2,
      deletions: 1,
      patch: PATCH,
      note: "Alerts now come an hour before the rain, as you asked.",
    }),
  ],
  [
    "shown-desktop",
    {
      type: DESKTOP_VIEW_TYPE,
      body: JSON.stringify({
        picture: "shown-screen",
        at: now - 5 * MINUTE,
        note: "Sign in to the county archive here, then tell me.",
      }),
    },
  ],
  [
    "shown-screen",
    {
      type: "image/svg+xml",
      body: `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="800" font-family="system-ui,sans-serif"><rect width="1280" height="800" fill="#f3efe6"/><rect width="1280" height="84" fill="#dfe3ea"/><rect x="24" y="44" width="900" height="30" rx="15" fill="#fff"/><text x="44" y="65" font-size="16" fill="#444">archive.example.org/sign-in</text><rect x="420" y="200" width="440" height="400" rx="12" fill="#fff" stroke="#d8d2c4"/><text x="460" y="260" font-size="30" font-weight="700" fill="#33302a">County archive</text><text x="460" y="318" font-size="18" fill="#666">Reader’s ticket</text><rect x="460" y="332" width="360" height="48" rx="6" fill="#fff" stroke="#b9b2a2"/><text x="460" y="418" font-size="18" fill="#666">Password</text><rect x="460" y="432" width="360" height="48" rx="6" fill="#fff" stroke="#b9b2a2"/><rect x="460" y="516" width="360" height="50" rx="6" fill="#2f5d50"/><text x="604" y="548" font-size="20" fill="#fff">Sign in</text></svg>`,
    },
  ],
]) {
  PREVIEW_FILES.set(id, file);
}
const SENT = [
  ["shown-page", "The register, page 12.svg", "image/svg+xml", 41_000, 5],
  ["photo-apollo", "St Cuthbert's.svg", "image/svg+xml", 39_000, 7],
  ["sent-notes", "What we know so far.md", "text/markdown", 2100, 9],
  ["sent-tree", "Harris family tree.pdf", "application/pdf", 240_000, 12],
  ["sent-scan", "Register, page 12.pdf", "application/pdf", 30_000, 14],
  ["sent-letter", "Family.docx", "application/octet-stream", 12_000, 20],
  ["sent-costs", "Costs.xlsx", "application/octet-stream", 7000, 25],
  ["sent-zip", "Records.zip", "application/zip", 600, 30],
  ["sent-readings", "readings.json", "application/json", 300, 60],
  ["sent-script", "count.py", "text/plain", 300, 70],
  ["sent-search", "search.mjs", "text/plain", 3000, 75],
  ["sent-patch", "alerts.patch", "text/plain", 800, 80],
  ["sent-found", "Everyone found so far.csv", "text/csv", 9000, 90],
].map(([id, name, contentType, size, ago]) => ({
  id,
  name,
  contentType,
  size,
  createdAt: now - ago * MINUTE,
}));
const MODELS = {
  default: { model: "antigravity/gemini-4-neon", thinking: "high" },
  models: [
    ...[
      "claude-fable-5-1 Claude Fable 5.1",
      "claude-fable-5-2 Claude Fable 5.2",
      "claude-haiku-4-5 Claude Haiku 4.5",
      "claude-haiku-5-5 Claude Haiku 5.5",
      "claude-opus-5-5 Claude Opus 5.5",
      "claude-opus-5-6 Claude Opus 5.6",
      "claude-sonnet-5-5 Claude Sonnet 5.5",
      "claude-sonnet-5-6 Claude Sonnet 5.6",
    ].map((line) => {
      const [id, ...name] = line.split(" ");
      return {
        id: `anthropic/${id}`,
        name: name.join(" "),
        provider: "Anthropic",
        thinking: ["off", "low", "medium", "high"],
        speeds: ["standard"],
        contextWindow: 1_000_000,
        compactsAt: 500_000,
      };
    }),
    ...[
      "gpt-5.6-luna GPT-5.6 Luna",
      "gpt-5.6-sol GPT-5.6 Sol",
      "gpt-5.6-terra GPT-5.6 Terra",
      "gpt-6-luna GPT-6 Luna",
      "gpt-6.1-terra GPT-6.1 Terra",
      "gpt-6.2-sol GPT-6.2 Sol",
      "gpt-6.3-astra GPT-6.3 Astra",
    ].map((line) => {
      const [id, ...name] = line.split(" ");
      return {
        id: `openai-codex/${id}`,
        name: name.join(" "),
        provider: "OpenAI Codex",
        thinking: ["low", "medium", "high", "xhigh"],
        speeds: ["standard", "fast"],
        contextWindow: 400_000,
      };
    }),
    ...[
      "claude-haiku-5-5 Claude Haiku 5.5",
      "deepseek-v4-pro DeepSeek V4 Pro",
      "glm-5.4 GLM-5.4",
      "gpt-6-luna GPT-6 Luna",
      "grok-4.7 Grok 4.7",
      "kimi-k3.2-flash Kimi K3.2 Flash",
      "minimax-m4 MiniMax M4",
      "muse-ember-1.1 Muse Ember 1.1",
      "qwen4-max Qwen4 Max",
    ].map((line) => {
      const [id, ...name] = line.split(" ");
      return {
        id: `opencode-go/${id}`,
        name: name.join(" "),
        provider: "OpenCode Go",
        thinking: ["low", "medium", "high"],
        speeds: ["standard"],
        contextWindow: 256_000,
      };
    }),
    ...[
      "claude-opus-5-6 Claude Opus 5.6",
      "claude-sonnet-5-6 Claude Sonnet 5.6",
      "deepseek-v4.1-flash DeepSeek V4.1 Flash",
      "gemini-4-neon Gemini 4 Neon",
      "glm-5.4 GLM-5.4",
      "gpt-6.3-astra GPT-6.3 Astra",
      "grok-4.7 Grok 4.7",
      "kimi-k3.1-pro Kimi K3.1 Pro",
      "minimax-m3 MiniMax M3",
      "mistral-large-4 Mistral Large 4",
    ].map((line) => {
      const [id, ...name] = line.split(" ");
      return {
        id: `radius/${id}`,
        name: name.join(" "),
        provider: "Radius",
        thinking: ["low", "medium", "high"],
        speeds: ["standard"],
        contextWindow: 400_000,
      };
    }),
    ...["grok-4.6 Grok 4.6", "grok-4.7 Grok 4.7"].map((line) => {
      const [id, ...name] = line.split(" ");
      return {
        id: `xai/${id}`,
        name: name.join(" "),
        provider: "xAI",
        thinking: ["low", "medium", "high"],
        speeds: ["standard"],
        contextWindow: 256_000,
      };
    }),
    ...[
      "default Antigravity's own choice",
      "gemini-4-carbon Gemini Carbon",
      "gemini-4-helium Gemini Helium",
      "gemini-4-hydrogen Gemini Hydrogen",
      "gemini-4-neon Gemini Neon",
    ].map((line) => {
      const [id, ...name] = line.split(" ");
      return {
        id: `antigravity/${id}`,
        name: name.join(" "),
        provider: "Google Antigravity",
        thinking: ["low", "medium", "high"],
        speeds: ["standard"],
        contextWindow: 1_000_000,
      };
    }),
  ],
};

const DAY_MS = 86_400_000;
const LIMITS = {
  at: 0,
  windows: [],
  unread: (process.env.PREVIEW_UNREAD ?? "").split(","),
  plans: {
    radius: {
      at: Date.now(),
      plan: "Pro",
      windows: [
        {
          hours: 744,
          used: 0.21,
          resetsAt: Date.now() + 12 * DAY_MS,
          dollars: { used: 8.82, of: 42 },
        },
      ],
    },
    anthropic: {
      at: Date.now() - 4 * 60_000,
      windows: [
        { hours: 5, used: 0.13, resetsAt: Date.now() + 2 * 3_600_000 },
        { hours: 168, used: 0.18, resetsAt: Date.now() + 3 * DAY_MS },
        { hours: 168, used: 0.62, resetsAt: Date.now() + 3 * DAY_MS, models: "Fable" },
      ],
    },
    "openai-codex": {
      at: Date.now() - 2 * 60_000,
      windows: [
        { hours: 5, used: 0.46, resetsAt: Date.now() + 2 * 3_600_000 },
        { hours: 168, used: 0.29, resetsAt: Date.now() + 4 * DAY_MS },
      ],
    },
    xai: {
      at: Date.now(),
      windows: [{ hours: 168, used: 0.36, resetsAt: Date.now() + 5 * DAY_MS }],
    },
    "opencode-go": {
      at: Date.now(),
      windows: [
        { hours: 5, used: 0.08, resetsAt: Date.now() + 3 * 3_600_000 },
        { hours: 168, used: 0.27, resetsAt: Date.now() + 4 * DAY_MS },
        { hours: 720, used: 0.41, resetsAt: Date.now() + 17 * DAY_MS },
      ],
    },
    antigravity: {
      at: Date.now(),
      windows: [
        { hours: 5, used: 0.01, resetsAt: Date.now() + 3_600_000 },
        { hours: 168, used: 0.23, resetsAt: Date.now() + 2 * DAY_MS },
        {
          hours: 5,
          models: "Claude",
          isApart: true,
          used: 0.6,
          resetsAt: Date.now() + 2 * 3_600_000,
        },
        {
          hours: 168,
          models: "Claude",
          isApart: true,
          used: 0.48,
          resetsAt: Date.now() + 4 * DAY_MS,
        },
      ],
    },
  },
};
const used = (cost) => ({
  input: Math.round(cost * 9e3),
  output: Math.round(cost * 2e4),
  cacheRead: Math.round(cost * 1.6e6),
  cacheWrite: Math.round(cost * 9e4),
  cost,
});

function usageReport(count) {
  const days = Array.from({ length: count }, (_, back) =>
    new Date(Date.now() - (count - 1 - back) * DAY_MS).toISOString().slice(0, 10),
  );
  const rows = [];
  for (const [index, day] of days.entries()) {
    for (const [place, { id, model }] of agents.entries()) {
      if ((index * 7 + place * 5) % 4 !== 0) {
        const answers = place % 3 === 1 ? "openai-codex/gpt-6.3-astra" : model;
        rows.push({
          day,
          agentId: id,
          model: answers,
          ...used(((index * 13 + place * 29) % 40) / 10),
        });
      }
    }
  }
  const missed = rows.flatMap(({ day, agentId, model, cost }, at) => {
    const cause = ["expired", "compaction", "expired", "model", "other"][at % 5];
    const tokens = Math.round(cost * 65_000);
    return at % 3 === 0 && tokens > 0 && !model.startsWith("antigravity/")
      ? [{ day, agentId, model, cause, times: 1 + (at % 4), tokens, cost: (tokens * 7.6) / 1e6 }]
      : [];
  });
  return {
    since: Date.now() - 40 * DAY_MS,
    days,
    rows,
    byKey: [],
    misses: {
      since: Date.now() - 40 * DAY_MS,
      rows: missed,
      alerts: costSettings.cache,
      warm: {
        ...costSettings.warm,
        rows: rows.flatMap(({ day, agentId, model, cost }, at) =>
          model.startsWith("anthropic/") && at % 4 === 0 && cost > 0
            ? [
                { day, agentId, model, kind: "renewed", times: 3, tokens: 5e5, cost: 0.1 },
                ...(at % 8 === 0
                  ? [{ day, agentId, model, kind: "saved", times: 1, tokens: 1e5, cost: 0.78 }]
                  : []),
              ]
            : [],
        ),
        rules: [
          { project: "weather-app", isHelper: false, turns: 6, pauses: 210, back: 98, hours: 10.2 },
          { project: null, isHelper: false, turns: 6, pauses: 50, back: 31, hours: 7.4 },
          { project: "weather-app", isHelper: true, turns: 1, pauses: 77, back: 4, hours: 1.9 },
          {
            project: "Australia 2026",
            isHelper: false,
            turns: 6,
            pauses: 18,
            back: 14,
            hours: 7.4,
          },
          { project: "website", isHelper: true, turns: 1, pauses: 37, back: 0, hours: 1 },
        ],
      },
    },
    projects,
  };
}

const planPrices = { anthropic: 200 };
/** The project that each cost no agent had was put in. */
const costProjects = new Map();

const costSettings = {
  alerts: { then: "fix", times: 3, least: 3, day: 50, month: 400, perHour: 2, idle: 2 },
  sleep: { quiet: 1, programs: 5, used: 20 },
  cache: { then: "report", below: 95, least: 100 },
  warm: { isOn: true },
};

function bills(asked) {
  const today = new Date().toISOString().slice(0, 10);
  const month = asked ?? today.slice(0, 7);
  const [year, number] = month.split("-").map(Number);
  const before = new Date(Date.UTC(year, number - 2, 1)).toISOString().slice(0, 7);
  const days = Array.from(
    { length: 31 },
    (_, index) => `${month}-${String(index + 1).padStart(2, "0")}`,
  ).filter((day) => day <= today && !Number.isNaN(Date.parse(day)));
  const cloudflare = [];
  const github = [];
  for (const [index, day] of days.entries()) {
    for (const [place, { id }] of agents.entries()) {
      if ((index * 3 + place * 5) % 3 === 0) {
        cloudflare.push(
          { day, product: "sandboxes", agentId: id, cost: ((index + place) % 5) / 8 },
          { day, product: "durableObjects", agentId: id, cost: 0.01 },
        );
      }
      if ((index + place * 3) % 7 === 0) {
        cloudflare.push({ day, product: "builds", agentId: id, cost: 0.21 });
        const minutes = 4 + ((index + place) % 9);
        github.push({
          day,
          product: "Actions",
          agentId: id,
          cost: 0,
          minutes,
          worth: minutes * 0.006,
        });
      }
    }
    cloudflare.push(
      { day, product: "d1", source: "worker:kb-view", cost: index === 22 ? 24 : 0.4 },
      { day, product: "r2", source: "r2:files", cost: 0.04 },
      { day, product: "containers", source: "gone", cost: 0.2 },
      ...(index % 2 === 0 ? [{ day, product: "jobs", source: "job:nightly", cost: 0.12 }] : []),
    );
    github.push({ day, product: "Actions", cost: 0, minutes: 60, worth: 0.36 });
  }
  return {
    month,
    months: asked === undefined ? [before, month] : [...new Set([asked, today.slice(0, 7)])],
    days,
    since: `${before}-26`,
    pushesSince: Date.now() - 3 * DAY_MS,
    cloudflare: { plan: 5, readAt: Date.now() - 6 * 60_000, rows: cloudflare },
    ...(month === today.slice(0, 7) && {
      measures: {
        day: days.at(-2) ?? today,
        total: 12.82,
        pace: { month, spent: 41.2, projected: 312, budget: costSettings.alerts.month },
        agentHours: 435,
        perHour: 0.029,
        usualPerHour: 0.052,
        idleUsd: 0.75,
        idle: [
          { agentId: agents[0].id, usd: 0.32, why: "programs" },
          { agentId: agents[1].id, usd: 0.3, why: "busy" },
        ],
        storage: { days: 7, gb: 212, monthly: 3.18 },
      },
    }),
    ...(settings.keys.some(({ provider }) => provider === "github-billing") && {
      github: { readAt: Date.now() - 6 * 60_000, included: 18, rows: github },
    }),
    sailbox: {
      readAt: Date.now() - 6 * 60_000,
      rows: days.map((day) => ({ day, agentId: agents[0].id, cost: 0.08 })),
    },
    e2b: days.map((day) => ({ day, agentId: agents[0].id, cost: 0.15 })),
    keys: [],
    covered: usageReport(days.length).rows.map(({ day, agentId, cost }) => ({
      day,
      agentId,
      cost,
    })),
    projects,
    sources: ["worker:kb-view", "r2:files", "job:nightly", "gone"].map((source) => ({
      source,
      isChosen: costProjects.has(source),
      ...(costProjects.has(source) && { project: costProjects.get(source) }),
    })),
    settings: costSettings,
    plans: ["anthropic", "openai-codex", "github"].map((provider) => ({
      provider,
      ...(planPrices[provider] !== undefined && { monthly: planPrices[provider] }),
    })),
  };
}

const saidIndex = new SaidIndex(nodeSql());
const saidChars = Number(process.env.PREVIEW_SAID ?? 0);
if (saidChars > 0) {
  const paragraphs = execFileSync("git", ["log", "-20000", "--format=%B"], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 2 ** 30,
  }).split(/\n{2,}/);
  const heads = agents.filter(({ parentId }) => parentId === undefined);
  let left = saidChars;
  for (let entry = 1; left > 0; entry += 1) {
    const text = Array.from(
      { length: 1 + (entry % 5) },
      (_, at) => paragraphs[(entry * 7919 + at) % paragraphs.length],
    ).join("\n\n");
    left -= text.length;
    const at = Date.now() - entry * 60_000;
    saidIndex.add(heads[entry % heads.length].id, [{ entry: 100_000 + entry, part: 0, at, text }]);
  }
}
function indexOfSaid() {
  for (const [id, entries] of chats) {
    saidIndex.add(id, saidIn(entries));
  }
  saidIndex.setOwn(agents.flatMap(({ id, parentId }) => (parentId === undefined ? [id] : [])));
  return saidIndex;
}
const search = (query, mayCorrect) => indexOfSaid().search(query, undefined, mayCorrect);

const STARTED_WITH = [
  ["platform", "preamble", 15_570, 5988],
  ["platform", "working-ahead", 1010, 389],
  ["owner", "owner-instructions", 5560, 2139],
  ["project", "project", 520, 200],
  ["project", "AGENTS.md", 21_400, 8231],
  ["skills", "skills", 4218, 1623],
  ["connections", "added-connectors", 640, 247],
  ["secrets", "secrets", 1890, 727],
  ["tools", "ask_owner", 6115, 2352],
  ["tools", "sessions_sql", 4920, 1893],
  ["tools", "tool_search", 2508, 965],
  ["tools", "send_file", 2495, 960],
  ["tools", "agent_start", 2334, 898],
  ["tools", "schedule", 1762, 678],
  ["tools", "bash", 912, 351],
  ["connection tools", "gmail__search_threads", 1480, 570],
  ["message", "first message", 2210, 850],
].map(([kind, name, chars, tokens]) => ({ kind, name, chars, tokens }));

function startOf({ model, createdAt }) {
  const isCli = model.startsWith("antigravity/");
  const sum = STARTED_WITH.reduce((total, { tokens }) => total + tokens, 0);
  return {
    at: createdAt,
    model,
    counted: isCli ? "Gemini heuristic, tools ÷ 3.1" : "Claude 4.7+ heuristic",
    pictures: 0,
    measured: isCli ? sum + 11_420 : sum + 612,
    parts: [
      ...STARTED_WITH,
      ...(isCli
        ? [{ kind: "cli", name: "Antigravity CLI", chars: 0, tokens: 11_420, byDifference: true }]
        : []),
    ],
  };
}

const READS = {
  usage: (one) => ({
    start: startOf(one),
    billed: {
      cloudflare: { own: 2.41, below: 0.73 },
      github: { own: 0, below: 0, minutes: 34 },
    },
    models: [{ model: one.model, requests: 212, ...used(38.9) }],
    tools: [
      { name: "bash", calls: 143, characters: 912_000 },
      { name: "read", calls: 61, characters: 640_000 },
    ],
  }),
  changes: (one) => ({
    ...(one.repo === undefined ? { state: "none" } : CHANGES),
    sent: one.id === "parish" ? SENT : [],
  }),
  files: () => ["README.md", "src/alerts.ts", "src/alerts.test.ts"],
  entries: (one, _body, query) => {
    const all = entriesOf(one);
    const ids = query?.get("ids")?.split(",").map(Number);
    if (ids !== undefined) {
      return all.filter((entry) => ids.includes(entry.id));
    }
    const through = Number(query?.get("through"));
    const older = Number.isFinite(through) ? all.filter((entry) => entry.id <= through) : all;
    const size = 50;
    const start = Math.max(0, older.length - size);
    const entries = older.slice(start);
    const before = older.slice(0, start);
    const earlier = before.at(-1)?.id;
    return {
      entries: briefly(entries),
      ...(earlier !== undefined && {
        earlier,
        ...earlierContextOf(before, entries[0], one.parentId !== undefined),
      }),
    };
  },
};
function changeFamily(one, change) {
  const family = new Set([one]);
  for (const head of family) {
    Object.assign(head, change);
    for (const child of agents.filter(({ parentId }) => parentId === head.id)) {
      family.add(child);
    }
  }
  return [...family].map(({ id }) => id);
}

const WRITES = {
  /** The phone explorer chooses when each bit reaches the reader. */
  bit: (one, { text }) => {
    if (one.id === "long") {
      if (longAnswer === undefined) {
        hear(one, "Go on", { byHand: true });
      }
      nextBit(one, text);
    }
  },
  given: () => {},
  skip: (one, { ids }) => {
    if (!one.asks?.length) {
      return;
    }
    one.asks = one.asks.filter(({ id }) => !ids.includes(id));
    if (one.asks.length === 0) {
      one.needsYou = undefined;
    }
  },
  messages: (one, { text, answers, steer, id }) => {
    // An answer sent twice finds its question gone.
    const said = (answers ?? []).flatMap(({ id, text: answer }) => {
      const ask = one.asks?.find((other) => other.id === id);
      return ask === undefined ? [] : [`${ask.question}\n→ ${answer}`];
    });
    one.asks = answers && one.asks?.filter(({ id }) => answers.every((other) => other.id !== id));
    const spoken = answers ? said.join("\n\n") : text;
    if (live(one.id).busy) {
      const list = queuedByAgent.get(one.id) ?? [];
      list.push({ id: nextQueuedId++, messageId: id, text: spoken, steer: steer === true });
      queuedByAgent.set(one.id, list);
      tell(one.id, { type: "update", entries: [], live: live(one.id) });
      return;
    }
    hear(one, spoken, { messageId: id });
  },
  project: (one, { project }) => {
    const sharing = projects.find((item) => item.id === project)?.sharing ?? workspace.sharing;
    const moved = changeFamily(one, {
      project: inProject(project),
      sharing: sharing === "private" ? undefined : sharing,
    });
    return { agents: moved, project, sharing };
  },
  seen: (one, { through }) =>
    Object.assign(one, { unread: through === 0, ...(through > 0 && { seenAt: Date.now() }) }),
  retry: (one) => {
    Object.assign(one, { status: "running", needsYou: undefined, activity: undefined });
    tell(one.id, { type: "update", entries: [], live: live(one.id) });
  },
  pin: (one, { pinned }) =>
    Object.assign(one, {
      pinned,
      pinOrder: pinned
        ? Math.min(0, ...agents.flatMap((other) => (other.pinned ? [other.pinOrder ?? 0] : []))) - 1
        : undefined,
    }),
  later: (one, { until, pin }) =>
    Object.assign(one, {
      later:
        until === null
          ? undefined
          : { at: Date.now(), until: until === "news" ? undefined : until, pin },
      ...(pin && { pinned: true }),
    }),
  name: (one, { name }) => Object.assign(one, { name }),
  abort: (one, { onlyPending }) => {
    if (
      onlyPending === undefined ||
      live(one.id).queued.some(({ messageId }) => onlyPending.includes(messageId))
    ) {
      stopWork(one, "idle");
    }
  },
  stop: (one) => {
    const family = new Set([one]);
    for (const head of family) {
      stopWork(head, "stopped");
      Object.assign(head, { schedules: [], watches: [], portals: [] });
      for (const child of agents.filter(({ parentId }) => parentId === head.id)) {
        family.add(child);
      }
    }
    return { stopped: [...family].map(({ id }) => id) };
  },
  archive: (one) => ({ archived: changeFamily(one, { archivedAt: Date.now() }), warnings: [] }),
  restore: (one) => ({ restored: changeFamily(one, { archivedAt: undefined }) }),
  watches: (one, { stop }) =>
    Object.assign(one, { watches: one.watches?.filter((url) => url !== stop) }),
  schedules: (one, { stop, run, pause, resume }) => {
    const now = Date.now();
    const schedules = one.schedules
      ?.filter(({ id }) => id !== stop)
      .map((row) =>
        row.id === pause
          ? { ...row, isPaused: true }
          : row.id === resume
            ? { ...row, isPaused: false }
            : row.id === run
              ? { ...row, nextAt: now, startedAt: row.script === undefined ? undefined : now }
              : row,
      );
    Object.assign(one, { schedules });
    if (run !== undefined) {
      setTimeout(() => {
        Object.assign(one, {
          schedules: one.schedules.map((row) =>
            row.id === run ? { ...ran(row), startedAt: undefined } : row,
          ),
        });
      }, 3000);
    }
  },
  portals: (one, { open, close }) => {
    if (open !== undefined) {
      // Like the Worker's, each address is a new one, or the page would not load the app again.
      return {
        url: `/portal-app/${open}?ticket=${randomUUID()}`,
        address: `https://${one.id}-${open}.portals.example/`,
      };
    }
    Object.assign(one, { portals: one.portals?.filter(({ port }) => port !== close) });
    return undefined;
  },
  settings: (one, { model, thinking, speed }) => {
    Object.assign(one, { model, thinking, speed });
    tell(one.id, { type: "update", entries: [], live: live(one.id) });
  },
  compact: (one) => {
    setTimeout(() => {
      add(one, (id) => ({
        id,
        role: "summary",
        parts: [{ type: "text", text: "They want two weeks from Sydney to Cairns without a car." }],
        at: Date.now(),
      }));
    }, 4000);
    return new Promise((resolve) => {
      setTimeout(() => resolve({ ok: true }), 4000);
    });
  },
  sharing: (one, { sharing }) => ({
    agents: changeFamily(one, { sharing: sharing === "private" ? undefined : sharing }),
    sharing,
  }),
};

function snapshotOf(one) {
  const all = entriesOf(one);
  if (one.id === "long" || all.length <= 50) {
    return { type: "snapshot", entries: briefly(all), live: live(one.id) };
  }
  const start = all.length - 50;
  const entries = all.slice(start);
  const before = all.slice(0, start);
  const earlier = before.at(-1)?.id;
  return {
    type: "snapshot",
    entries: briefly(entries),
    ...(earlier !== undefined && {
      earlier,
      ...earlierContextOf(before, entries[0], one.parentId !== undefined),
    }),
    live: live(one.id),
  };
}

function stream(one, response) {
  response.writeHead(200, { "content-type": "text/event-stream" });
  const open = readers.get(one.id) ?? new Set();
  readers.set(one.id, open.add(response));
  response.on("close", () => open.delete(response));
  response.write(`data: ${JSON.stringify(snapshotOf(one))}\n\n`);
}

const BEARER = 'added to HTTPS requests to registry.npmjs.org as "Authorization: Bearer {secret}"';
const stored = (provider, type, daysAgo) => ({ provider, type, updatedAt: now - daysAgo * DAY });
const settings = {
  sandboxProvider: "cloudflare",
  profiles: [],
  runners: [
    {
      id: "mac",
      owner: "ada",
      name: "MacBook Pro",
      hostname: "adas-macbook-pro",
      platform: "darwin",
      defaultCwd: "/Users/ada/work",
      online: true,
      createdAt: now - 14 * DAY,
    },
    {
      id: "studio",
      owner: "ada",
      name: "Mac Studio",
      hostname: "mac-studio",
      platform: "darwin",
      defaultCwd: "/Users/ada",
      online: false,
      createdAt: now - 30 * DAY,
    },
  ],
  signIns: [
    {
      provider: "anthropic",
      name: "Anthropic",
      subscription: "Anthropic (Claude Pro/Max)",
      signsIn: true,
      takesKey: true,
      signedIn: stored("anthropic", "oauth"),
    },
    {
      provider: "antigravity",
      name: "Google Antigravity",
      subscription: "Google Antigravity (Google AI plan, in Antigravity)",
      signsIn: true,
      takesKey: false,
      signedIn: stored("antigravity", "oauth", 3),
    },
    {
      provider: "openai-codex",
      name: "OpenAI Codex",
      subscription: "OpenAI (ChatGPT Plus/Pro)",
      signsIn: true,
      takesKey: false,
      signedIn: stored("openai-codex", "oauth", 9),
    },
    {
      provider: "xai",
      name: "xAI",
      subscription: "xAI (Grok/X subscription)",
      signsIn: true,
      takesKey: true,
      signedIn: stored("xai", "oauth", 1),
    },
    {
      provider: "radius",
      name: "Radius",
      signsIn: true,
      takesKey: true,
      signedIn: stored("radius", "oauth", 0),
    },
    { provider: "openrouter", name: "OpenRouter", signsIn: true, takesKey: true },
    {
      provider: "opencode-go",
      name: "OpenCode Go",
      signsIn: false,
      takesKey: true,
      signedIn: stored("opencode-go", "api_key", 2),
    },
    { provider: "mistral", name: "Mistral", signsIn: false, takesKey: true },
  ],
  keys: [stored("github", "api_key", 40), stored("slack-bot", "api_key", 40)],
  connectors: [
    {
      id: "linear",
      access: "open",
      description: "Linear issues and projects",
      auth: "oauth",
      state: "ready",
      tools: 23,
      offered: 23,
      approval: 0,
    },
    {
      id: "notion",
      access: "open",
      description: "Notion pages and databases",
      auth: "oauth",
      state: "not connected",
      tools: 0,
      offered: 0,
      approval: 0,
    },
    {
      id: "monaco",
      access: "read",
      description: "Monaco CRM: accounts, deals, contacts",
      auth: "bearer",
      state: "not connected",
      tools: 0,
      offered: 0,
      approval: 0,
    },
    {
      id: "superhuman",
      access: "write",
      description:
        "Superhuman email and calendar as the owner: read and draft; sending needs their approval",
      auth: "oauth",
      state: "ready",
      tools: 41,
      offered: 33,
      approval: 9,
      takesAccounts: true,
    },
  ],
  accounts: [{ email: "ada@example.com", isDefault: true }],
  decides: {
    text: [
      '- **Fix the class, not the case.** After a bug: "find them all, properly and thoroughly root cause, and address together", "solve the general case here / shift left".',
      '- **Finish it.** "you should merge and do things to conclusion", "we should release by default".',
      '- **Show it.** "wherever they can show pics/video they should".',
    ].join("\n"),
    weekly: true,
    changedAt: now - 2 * DAY,
  },
  details: {
    phone: PHONE,
    addresses: [
      {
        id: "home",
        name: "Home",
        address: {
          street: "1 Main St",
          unit: "Apt 2",
          city: "New York",
          region: "NY",
          postcode: "10001",
          country: "United States",
        },
      },
      {
        id: "office",
        name: "Office",
        address: {
          street: "10 Example Street",
          city: "London",
          postcode: "N1 1AA",
          country: "United Kingdom",
        },
      },
    ],
  },
  secrets: [
    {
      name: "NPM_TOKEN",
      use: {
        kind: "proxy",
        hosts: ["registry.npmjs.org"],
        header: "Authorization: Bearer {secret}",
      },
      how: BEARER,
      updatedAt: now - 3 * DAY,
    },
    {
      name: "CARD",
      use: { kind: "typed", form: "card", card: "Visa ending 4242" },
      how: "Visa ending 4242, typed into payment forms when you approve; agents cannot read it",
      updatedAt: now - 2 * HOUR,
    },
    {
      name: "SENTRY_TOKEN",
      repos: [APP],
      use: { kind: "env" },
      how: "environment variable, readable by agents",
      updatedAt: now - DAY,
    },
    {
      name: "DEPLOY_TOKEN",
      repos: [APP, SITE],
      use: { kind: "env" },
      how: "environment variable, readable by agents",
      updatedAt: now - DAY,
    },
  ],
  logins: new Map(),
};

/** A sign-in as the Worker steps through it: Claude asks for a code to paste, ChatGPT shows one to type. */
function loginStep(id, provider, method) {
  const step = { id, provider, state: "waiting" };
  if (method === "api_key") {
    step.ask = { message: "Enter the API key", secret: true };
  } else if (provider === "anthropic") {
    step.open = { url: "https://claude.ai/oauth/authorize?client_id=preview" };
    step.ask = { message: "Paste the code from Claude", placeholder: "code#state", secret: true };
  } else if (provider === "openrouter") {
    step.open = { url: "https://openrouter.ai/auth?code_challenge=preview" };
    step.comesBack = true;
  } else if (method === "browser") {
    step.open = { url: "https://auth.openai.com/oauth/authorize?client_id=preview" };
    step.ask = {
      message:
        "Complete login in your browser, or paste the authorization code / redirect URL here:",
      placeholder: "http://localhost:1455/auth/callback?code=...",
      secret: false,
    };
  } else {
    step.code = { url: "https://auth.openai.com/codex/device", text: "ND75-5SR1P" };
    step.takesLink = provider === "openai-codex";
  }
  return step;
}

function signIn(provider, type) {
  const row = settings.signIns.find((one) => one.provider === provider);
  if (row !== undefined) {
    row.signedIn = stored(provider, type, 0);
  }
}

function settingsAnswer(method, kind, id, body, query) {
  if (kind === "whoami") {
    return { owner: "ada", role: "admin", displayName: "Ada Lovelace" };
  }
  if (kind === "logins" && id === undefined) {
    if (method === "GET") {
      return settings.signIns;
    }
    const step = loginStep(randomUUID(), body.provider, body.method);
    settings.logins.set(step.id, {
      step,
      polls: 0,
      type: body.method === "api_key" ? "api_key" : "oauth",
    });
    return step;
  }
  if (kind === "logins") {
    const login = settings.logins.get(id);
    if (login === undefined || method === "DELETE") {
      settings.logins.delete(id);
      return method === "DELETE" ? { cancelled: true } : undefined;
    }
    login.polls++;
    if (method === "POST" && body.answer.includes("fail")) {
      login.step = {
        ...login.step,
        state: "failed",
        error: "The provider refused that code.",
        ask: undefined,
      };
    } else if (method === "POST" || login.polls > 3) {
      const { provider } = login.step;
      signIn(provider, login.type);
      const row = settings.signIns.find((one) => one.provider === provider);
      login.step = { id, provider, state: "done", row };
    }
    return login.step;
  }
  if (kind === "providers") {
    if (method === "POST") {
      const provider = `custom-${body.name.toLowerCase().replaceAll(/[^a-z\d]+/g, "-")}`;
      const added = {
        provider,
        name: body.name,
        signsIn: false,
        takesKey: true,
        isCustom: true,
        signedIn: stored(provider, "api_key", 0),
      };
      settings.signIns.push(added);
      const { key: _, ...custom } = body;
      return { ...custom, id: provider, row: added };
    }
    settings.signIns = settings.signIns.filter((one) => one.provider !== id);
    return { ok: true };
  }
  if (kind === "links") {
    return [...publicLinks.values()].toSorted((a, b) => b.at - a.at);
  }
  if (kind === "profiles") {
    if (method === "GET") {
      return settings.profiles;
    }
    if (method === "DELETE") {
      settings.profiles = settings.profiles.filter((profile) => profile.name !== id);
      return { ok: true };
    }
    const profile = { name: body.name };
    settings.profiles.push(profile);
    return profile;
  }
  if (kind === "runners" && method === "GET") {
    return settings.runners;
  }
  if (kind === "sandbox-provider") {
    if (method === "PUT") {
      settings.sandboxProvider = body.provider;
    }
    return {
      provider: settings.sandboxProvider,
      hasKey: settings.keys.some((key) => key.provider === "e2b"),
      hasSailboxKey: settings.keys.some((key) => key.provider === "sailbox"),
    };
  }
  if (kind === "credentials") {
    const row = settings.signIns.find((one) => one.provider === id);
    if (method === "GET") {
      return [...settings.keys, ...settings.signIns.flatMap((one) => one.signedIn ?? [])];
    }
    settings.keys = settings.keys.filter((key) => key.provider !== id);
    if (row !== undefined) {
      delete row.signedIn;
    }
    if (method === "PUT") {
      const credential = stored(id, "api_key", 0);
      if (row !== undefined) {
        row.signedIn = credential;
      } else {
        settings.keys.push(credential);
      }
      return { ok: true, credential };
    }
    return { ok: true };
  }
  if (kind === "connectors") {
    if (method === "GET" && id === "directory") {
      return directory();
    }
    if (method === "PUT") {
      const known = settings.connectors.find((one) => one.id === id);
      const service = SERVICES.find((one) => one.id === (body.service ?? known?.service));
      const url = known?.added ?? body.url ?? service?.url ?? "https://mcp.example/mcp";
      if (known !== undefined) {
        known.access = body.access;
        const { access, auth, description, service, account } = known;
        return { id, url, access, auth, description, service, account };
      }
      const added = {
        id,
        description: body.description || service?.about || `MCP server at ${new URL(url).host}`,
        auth: body.auth ?? (service?.client === undefined ? "oauth" : "client"),
        access: body.access ?? "write",
        service: body.service,
        account: body.account,
      };
      settings.connectors.push({
        ...added,
        added: url,
        state: "not connected",
        tools: 0,
        offered: 0,
        approval: 0,
      });
      return { ...added, url };
    }
    const row = settings.connectors.find((one) => one.id === id);
    if (method === "GET" || row === undefined) {
      return method === "GET" ? settings.connectors : undefined;
    }
    if (method === "DELETE") {
      Object.assign(row, { state: "not connected", tools: 0, offered: 0, approval: 0 });
      delete row.authUrl;
      settings.connectors = settings.connectors.filter(
        (one) => one.added === undefined || one !== row,
      );
      return { removed: true };
    }
    if (row.auth === "bearer") {
      Object.assign(row, { state: "ready", tools: 12, offered: 9 });
      return { state: "ready" };
    }
    if (/^(?:gmail|google)/.test(row.service ?? "") && body.app === undefined) {
      return {
        state: "not connected",
        needsApp: {
          ...APPS.google,
          redirectUri: "https://cloud-agents.example.workers.dev/connectors/callback",
          hasOther: row.account !== undefined,
        },
      };
    }
    Object.assign(row, { state: "ready", tools: 30, offered: 30, approval: 18 });
    return { state: "ready" };
  }
  if (kind === "how-you-decide") {
    if (method === "PUT") {
      const { text, weekly } = body;
      Object.assign(settings.decides, {
        ...(weekly !== undefined && { weekly }),
        ...(text !== undefined && { text: text.trim(), changedAt: now }),
      });
    }
    return settings.decides;
  }
  if (kind === "details") {
    if (method === "PUT") {
      const { phone, ...others } = body;
      Object.assign(settings.details, others);
      if (others.email === "") {
        delete settings.details.email;
      }
      if (phone !== undefined) {
        settings.details.phone = phone === "" ? undefined : { ...PHONE, international: phone };
      }
    }
    return settings.details;
  }
  if (kind === "secrets") {
    const asked = query.getAll("repo");
    const isAsked = ({ repos }) =>
      repos === undefined ? asked.length === 0 : repos.some((repo) => asked.includes(repo));
    if (method === "GET") {
      return asked.length === 0
        ? settings.secrets
        : settings.secrets.filter((secret) => secret.repos === undefined || isAsked(secret));
    }
    const was = settings.secrets.find((secret) => secret.name === id && isAsked(secret));
    const others = settings.secrets.filter((secret) => secret !== was);
    if (method === "DELETE") {
      settings.secrets = others;
      return { deleted: id };
    }
    const use = body.use ?? was?.use ?? { kind: "env" };
    const how =
      use.kind === "env"
        ? "environment variable, readable by agents"
        : use.kind === "typed"
          ? `${use.form === "card" ? `Visa ending ${body.value ? JSON.parse(body.value).number.slice(-4) : "4242"}, typed into payment forms` : "typed into web pages"} when you approve; agents cannot read it`
          : `added to HTTPS requests to ${use.hosts.join(", ")} as "${use.header ?? "Authorization: Bearer {secret}"}"`;
    const repos =
      body.moveTo === undefined
        ? [...new Set([...(was?.repos ?? []), ...asked])]
        : (body.moveTo ?? []);
    const kept = { name: id, ...(repos.length > 0 && { repos }), use, how, updatedAt: now };
    settings.secrets = [...others, kept];
    return kept;
  }
  return undefined;
}

/** A key browsers can subscribe with; nothing is ever sent to them from here. */
const PUSH_KEY =
  "BEKmMBt8nvarhTdd3F0K3OaGebK7Bpa5KhKvks79DALfeZdQsRofrrU_vO5LS_uo4Zl_XZ8jc6WiQBXJx0tU_t0";
let notified = false;
const drafts = new Map();
const agentProfiles = new Map();
const savedEdits = new Set();

async function answer(method, path, body, query) {
  const [kind, id, action] = path.split("/").filter(Boolean);
  if (kind === "models") {
    return MODELS;
  }
  if (kind === "limits") {
    return LIMITS;
  }
  if (kind === "plan-prices") {
    if (body.monthly === null) {
      delete planPrices[id];
    } else {
      planPrices[id] = body.monthly;
    }
    return { ok: true };
  }
  if (kind === "cost-projects") {
    if (body.project === null) {
      costProjects.delete(body.source);
    } else {
      costProjects.set(body.source, body.project);
    }
    const home = bills().sources.find((one) => one.source === body.source);
    return { home };
  }
  if (kind === "cost-settings") {
    Object.assign(costSettings, body);
    return { ok: true };
  }
  if (kind === "pin-order") {
    body.order.forEach((id, place) => {
      const one = agents.find((agent) => agent.id === id);
      if (one !== undefined) {
        one.pinOrder = place;
      }
    });
    return { ok: true };
  }
  if (kind === "bills") {
    const answer = bills(query.get("month") ?? undefined);
    if (query.has("kept")) {
      return { ...answer, ...(costsMs > 0 && { isOld: true }) };
    }
    await new Promise((resolve) => {
      setTimeout(resolve, costsMs);
    });
    return answer;
  }
  if (kind === "usage-report") {
    return usageReport(Number(query.get("days")));
  }
  if (kind === "search" && id === "said") {
    return indexOfSaid().since(query.has("after") ? Number(query.get("after")) : undefined);
  }
  if (kind === "search") {
    const text = query.get("q") ?? "";
    const tasks = query.get("tasks");
    const inTasks = (words) => matching(agents.map(withEnd), words).map(({ id }) => id);
    if (tasks !== "include") {
      return tasks === null ? search(text, false).found : { found: [], ids: inTasks(text) };
    }
    const ids = inTasks(text);
    const said = search(text, ids.length === 0);
    return said.corrected === undefined
      ? { ...said, ids }
      : { ...said, ids: inTasks(said.corrected) };
  }
  if (kind === "repositories") {
    return [APP, SITE, ...OTHER_REPOS].map((repo) => ({ repo, private: false }));
  }
  if (method === "GET" && kind === "projects" && action === "agents") {
    return agents.flatMap((one) =>
      one.project?.id === id
        ? [
            {
              name: one.name,
              child: one.parentId !== undefined,
              archived: one.archivedAt !== undefined,
            },
          ]
        : [],
    );
  }
  const ofWorkspace = workspaceAnswer(method, kind, id, body, query);
  if (ofWorkspace !== undefined) {
    return ofWorkspace;
  }
  if (kind === "connectors" && action === "sign-in" && method === "POST") {
    const one = agents.find((agent) => agent.id === body.agent);
    const ask = one?.asks?.find(
      ({ connect }) => connect?.connector === id && connect.purpose === body.for,
    );
    if (ask !== undefined) {
      const address = signInServer.address();
      const goesThere = body.returns !== true || process.env.PREVIEW_SIGN_IN !== undefined;
      if (goesThere && address === null) {
        return { error: "The preview's sign-in page is unavailable." };
      }
      WRITES.skip(one, { ids: [ask.id] });
      one.activity = "Signed in on the preview";
      add(one, (key) => answered(key, one.activity, Date.now()));
      const chat = `/a/${one.id}`;
      const returns = body.returns === true ? chat : "";
      return {
        authUrl: goesThere ? `http://127.0.0.1:${address.port}/?returns=${returns}` : chat,
      };
    }
  }
  if (kind === "connectors" && action === "accounts") {
    if (method === "GET") {
      return settings.accounts;
    }
    setTimeout(
      () => settings.accounts.push({ email: "ada@home.example", isDefault: false }),
      10_000,
    );
    return { authUrl: "https://mail.superhuman.com/mcp/link?request_id=preview" };
  }
  const ofSettings = settingsAnswer(method, kind, id, body, query);
  if (ofSettings !== undefined) {
    return ofSettings;
  }
  if (kind === "list") {
    goOn();
    const list = listSince(query.get("since"));
    return query.get("tasks") === "preview"
      ? { ...list, agents: list.agents.map(compactTask) }
      : list;
  }
  if (kind === "approvals") {
    if (method === "POST" && body.reason?.includes("fail")) {
      return undefined;
    }
    return method === "GET" ? withViews(approvals) : decide(id, body);
  }
  if (kind === "drafts") {
    const versions = drafts.get(id) ?? new Map();
    if (method === "POST") {
      const edit = `${id}/${body.revision}`;
      if (!savedEdits.has(edit)) {
        savedEdits.add(edit);
        for (const replaced of [body.base, ...(body.replaces ?? [])]) {
          savedEdits.add(`${id}/${replaced}`);
          versions.delete(replaced);
        }
        if (body.message.length) {
          versions.set(body.revision, body.message);
        }
        drafts.set(id, versions);
      }
      return { count: versions.size };
    }
    const current = query.get("revision") ?? "";
    const keys = [...versions.keys()].sort((a, b) => a.localeCompare(b));
    const revision =
      keys.find((key) => (query.has("next") ? key > current : key >= current)) ?? keys[0] ?? "";
    return { revision, message: versions.get(revision) ?? [], count: versions.size };
  }
  if (kind === "push") {
    notified = method === "GET" ? notified : id !== "remove";
    return method === "GET" ? { key: PUSH_KEY, on: notified } : { ok: true };
  }
  const task = (kind === "said" && body.text) || (kind === "agents" && body.task);
  if (method === "POST" && id === undefined && task && task.includes("fail")) {
    return undefined;
  }
  if (kind === "said") {
    return id === undefined ? sayOf(body) : sendOne(id, Number(action), body.to);
  }
  if (kind !== "agents") {
    return undefined;
  }
  if (method === "GET" && action === "entries" && path.endsWith("/approvals")) {
    return [];
  }
  if (id === undefined && method === "GET") {
    return agents.map(withEnd);
  }
  if (id === undefined) {
    const made = agent(randomUUID(), automaticName(body.task), 0, { task: body.task });
    const into = projects.find((project) => project.id === body.project);
    const repo = body.repo ?? into?.repo;
    if (repo !== undefined && into === undefined && projectOfRepo(repo) === undefined) {
      projects.push({ id: randomUUID(), name: repo.split("/").at(-1), repo });
    }
    agents.unshift(
      Object.assign(
        made,
        typeof body.target === "string" && body.target !== "" && { target: body.target },
        repo && { repo },
        (into ?? repo) && { project: inProject(into?.id) ?? projectOfRepo(repo) },
      ),
    );
    if (body.sendsDraft) {
      drafts.get("new")?.delete(body.draftRevision);
    }
    chats.set(made.id, []);
    hear(made, body.task);
    return made;
  }
  const one = agents.find((known) => known.id === id);
  const does = (method === "GET" ? READS : WRITES)[action];
  if (
    one === undefined ||
    does === undefined ||
    (action === "messages" && body.text?.includes("fail"))
  ) {
    return undefined;
  }
  const answer = await does(one, body, query);
  if (action === "messages" && body.sendsDraft === true) {
    drafts.get(id)?.delete(body.draftRevision);
  }
  return answer ?? { ok: true };
}

const sayings = new Map();
const FILLERS = new Set(["about", "should", "there", "their", "would", "which", "please"]);

/** The preview's way of sorting: a sentence goes to the thread that has one of its longer words in its name. */
function sayOf({ key, text }) {
  const parts = text.split(/(?<=[.?!]) /).map((words) => {
    const long = (words.toLowerCase().match(/[a-z]{5,}/g) ?? []).filter((one) => !FILLERS.has(one));
    const known = agents.find(
      ({ name, parentId, archivedAt }) =>
        parentId === undefined &&
        archivedAt === undefined &&
        long.some((word) => name.toLowerCase().includes(word)),
    );
    const said = { words, files: 0, isNew: false, isTakenBack: false };
    if (words.endsWith("?")) {
      const about = known ?? agents[0];
      const last = `${about.name} is the one to look at: ${about.activity ?? "it has nothing new"}.`;
      return { ...said, answer: { text: last, about: [about.id] } };
    }
    return { ...said, ...goes(words, known?.id ?? "new") };
  });
  sayings.set(key, parts);
  return parts;
}

function goes(words, to) {
  if (to === "none") {
    return { agent: undefined, isNew: false, isTakenBack: true };
  }
  const isNew = to === "new";
  const made = isNew
    ? agent(randomUUID(), automaticName(words.replace(/[.?!]$/, "")), 0, { task: words })
    : agents.find(({ id }) => id === to);
  if (isNew) {
    agents.unshift(made);
    chats.set(made.id, []);
  }
  hear(made, words);
  return { agent: { id: made.id, name: made.name }, isNew, isTakenBack: false };
}

function sendOne(key, at, to) {
  const parts = sayings.get(key);
  const part = parts?.[at];
  if (part === undefined) {
    return undefined;
  }
  if (part.isNew) {
    agents.splice(
      agents.findIndex(({ id }) => id === part.agent.id),
      1,
    );
  }
  Object.assign(part, { answer: undefined }, goes(part.words, to));
  return parts;
}

const TYPES = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".css": "text/css",
  ".png": "image/png",
  ".woff2": "font/woff2",
};

const PORTAL_APP = `<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Weather app</title>
<body style="font: 16px system-ui; margin: 0; padding: 24px">
<h1 style="margin: 0 0 8px">Weather</h1>
<p>Lisbon, 19 °C, light rain until 4 pm.</p>
<button onclick="this.textContent = 'Refreshed ' + new Date().toLocaleTimeString()">Refresh</button>
</body>`;

async function bodyOf(request) {
  let text = "";
  for await (const chunk of request) {
    text += chunk;
  }
  return text.startsWith("{") ? JSON.parse(text) : {};
}

const serve = async (request, response) => {
  response.setHeader("x-preview-build", buildId);
  const { pathname, searchParams } = new URL(request.url ?? "/", "http://preview");
  if (pathname === "/api/files" && request.method === "POST") {
    const body = await new Response(Readable.toWeb(request)).bytes().catch(() => undefined);
    if (body === undefined) {
      return;
    }
    const id = randomUUID();
    const name = searchParams.get("name") ?? "file";
    const type = request.headers["content-type"] ?? "application/octet-stream";
    PREVIEW_FILES.set(id, { type, name, body });
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ id, name, contentType: type, size: body.length }));
    return;
  }
  if (pathname.startsWith("/api/")) {
    const body = await bodyOf(request).catch(() => undefined);
    if (body === undefined) {
      return;
    }
    await new Promise((resolve) => {
      setTimeout(resolve, slowMs);
    });
    const path = pathname.slice("/api".length);
    if (recordsTo !== undefined && path === "/app-events" && request.method === "POST") {
      const lines = (body.events ?? []).map((event) => `${JSON.stringify(event)}\n`);
      appendFileSync(recordsTo, lines.join(""));
      response.writeHead(204).end();
      return;
    }
    const tile = parseTileRequest(path.split("/").filter(Boolean));
    if (tile !== undefined && request.method === "GET") {
      const tileResponse = await tileAnswer(tile);
      response.writeHead(tileResponse.status, {
        "content-type": tileResponse.headers.get("content-type") ?? "image/png",
        "cache-control": tileResponse.headers.get("cache-control") ?? "no-store",
      });
      response.end(Buffer.from(await tileResponse.arrayBuffer()));
      return;
    }
    const previewFileId = /^\/files\/([\w-]+)$/.exec(path)?.[1];
    const previewFile = previewFileId === undefined ? undefined : PREVIEW_FILES.get(previewFileId);
    if (previewFile !== undefined && request.method === "GET") {
      const { type, name, body, still } = previewFile;
      const whole = Buffer.from(body);
      if (searchParams.get("as") === "still") {
        response.writeHead(still === undefined ? 404 : 200, { "content-type": "image/jpeg" });
        response.end(still);
        return;
      }
      const part = partOf(request.headers.range ?? null, whole.length);
      const isPart = typeof part === "object";
      response.writeHead(isPart ? 206 : 200, {
        "accept-ranges": "bytes",
        "content-length": isPart ? part.length : whole.length,
        "content-type": type,
        "cache-control": "no-store",
        ...(name !== undefined && {
          "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
        }),
        ...(isPart && {
          "content-range": `bytes ${part.offset}-${part.offset + part.length - 1}/${whole.length}`,
        }),
      });
      response.end(isPart ? whole.subarray(part.offset, part.offset + part.length) : whole);
      return;
    }
    const read = /^\/agents\/([\w-]+)\/snapshot$/.exec(path)?.[1];
    const readOne = agents.find((one) => one.id === read);
    if (readOne !== undefined) {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify(snapshotOf(readOne)));
      return;
    }
    if (/^\/agents\/[\w-]+\/profile$/.test(path)) {
      if (request.method === "PUT") {
        agentProfiles.set(path, body.profile);
      }
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ profile: agentProfiles.get(path) ?? null }));
      return;
    }
    if (/^\/agents\/[\w-]+\/link$/.test(path)) {
      if (request.method === "POST") {
        const shared = agents.find(({ id }) => path === `/agents/${id}/link`);
        if (shared !== undefined) {
          publicLinks.set(path, linkTo(shared));
        }
      } else if (request.method === "DELETE") {
        publicLinks.delete(path);
      }
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ link: publicLinks.get(path) ?? null }));
      return;
    }
    const asked = /^\/agents\/([\w-]+)\/since-asked$/.exec(path)?.[1];
    const askedOne = agents.find((one) => one.id === asked);
    if (askedOne !== undefined) {
      const newestFirst = async function* () {
        yield* entriesOf(askedOne).toReversed();
      };
      response.writeHead(200, { "content-type": "application/json" });
      response.end(
        JSON.stringify(await sinceAsked(newestFirst(), askedOne.parentId !== undefined)),
      );
      return;
    }
    const followed = /^\/agents\/([\w-]+)\/stream$/.exec(path)?.[1];
    const one = agents.find(({ id }) => id === followed);
    if (one !== undefined) {
      stream(one, response);
      return;
    }
    const found = await answer(request.method, path, body, searchParams);
    response.writeHead(found === undefined ? 404 : 200, { "content-type": "application/json" });
    const missing = { error: `The preview has no answer to ${request.method} ${path}` };
    response.end(JSON.stringify(found ?? missing));
    return;
  }
  if (pathname.startsWith("/portal-app/")) {
    response.writeHead(200, { "content-type": "text/html", "cache-control": "no-store" });
    response.end(PORTAL_APP);
    return;
  }
  const path = normalize(pathname);
  const file = extname(path) === "" ? "/index.html" : path;
  try {
    const bytes = readFileSync(join(folder, file));
    response.writeHead(200, {
      "content-type": TYPES[extname(file)] ?? "application/octet-stream",
      "cache-control": "no-store",
    });
    response.end(bytes);
  } catch {
    response.writeHead(404).end();
  }
};

/** A service that asks to be allowed at the end of a long page, as Google does, and what comes after that. */
const usedSignIns = new Set();
const serveSignIn = (request, response) => {
  const { pathname, searchParams } = new URL(request.url ?? "/", "http://preview");
  const returns = searchParams.get("returns") ?? "";
  const show = (status, page) => {
    response.writeHead(status, { "content-type": "text/html; charset=utf-8" });
    response.end(page);
  };
  if (pathname !== "/connectors/callback") {
    const back = `/connectors/callback?${new URLSearchParams({ returns, state: randomUUID() })}`;
    show(
      200,
      `<!doctype html><meta name="viewport" content="width=device-width"><title>Sign in</title><body style="font: 17px system-ui; padding: 24px"><h1>Allow agents?</h1><p style="height: 1200px">Scroll down.</p><p><a href="${back.replaceAll("&", "&amp;")}">Allow</a></p><p><a href="${back.replaceAll("&", "&amp;")}&amp;error=Its+owner+said+no.">Refuse</a></p>`,
    );
    return;
  }
  const app = `http://localhost:${server.address().port}`;
  const where = { settings: `${app}/settings`, isOver: returns === "" };
  const state = searchParams.get("state");
  if (state === null || usedSignIns.has(state)) {
    show(400, overduePage(where));
    return;
  }
  usedSignIns.add(state);
  const error = searchParams.get("error");
  if (error === null && returns !== "") {
    response.writeHead(303, { location: `${app}${returns}` }).end();
    return;
  }
  show(
    error === null ? 200 : 400,
    signInPage({
      ...where,
      worked: error === null,
      title: error === null ? "Gmail (alt) is connected" : "Gmail (alt) isn’t connected",
      detail: error ?? "The agent that asked has been told.",
    }),
  );
};
// At a host of its own, so that a phone puts its bar over it, as it does with a real one.
const signInServer = createServer(serveSignIn)
  .on("error", ({ message }) => console.error(`No sign-in to try: ${message}`))
  .listen(port === 0 ? 0 : port + 1);

const server = createServer((request, response) => {
  serve(request, response).catch((/** @type {unknown} */ error) => {
    console.error(`The preview failed to answer ${request.method} ${request.url}:`, error);
    if (response.headersSent) {
      response.destroy();
    } else {
      response.writeHead(500, { "content-type": "text/plain" }).end(String(error));
    }
  });
});
server.listen(port, () => {
  const origin = `http://localhost:${server.address().port}`;
  if (parentPort) {
    parentPort.postMessage({ origin, folder });
  } else {
    console.error(
      `Preview ${buildId} (PID ${process.pid}).${signInServer.listening ? ` Sign-in uses port ${signInServer.address().port}.` : ""}`,
    );
    console.log(origin);
  }
});
