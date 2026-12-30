// What each screen costs while nobody touches it: how often the page wakes up, what for, and what it asks the server.
// npm run page:cost -- [--seconds 10] [--wide] [--hidden] [--reduced] [--many 900] [--json file] [--url http://localhost:4173] [path or "path => script"]...
// Without --url it builds and serves the invented agents of scripts/preview-page.mjs, --many of them. The script after => runs in the page first.
// --hidden measures the page after its window was put away, --reduced as on a device set to reduce motion. "all cpu" is what every process of Chrome took together, the
// one that draws included, before the trace starts; "drawn/s" is how many pictures a second went to the screen.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { parseArgs, stripVTControlCharacters } from "node:util";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    seconds: { type: "string", default: "10" },
    wide: { type: "boolean", default: false },
    hidden: { type: "boolean", default: false },
    reduced: { type: "boolean", default: false },
    many: { type: "string" },
    json: { type: "string" },
    url: { type: "string" },
  },
});
const OPEN_THREADS = `document.querySelector('.place-menu a[href="/"]').click()`;
const SCREENS =
  positionals.length > 0
    ? positionals
    : [
        "/focus",
        `/ => ${OPEN_THREADS}`,
        "/scheduled",
        "/archive",
        "/new",
        "/a/works",
        "/a/devloop",
        "/settings",
        "/settings/models",
        "/cost",
      ];
const seconds = Number(values.seconds);
const PAGE_PORT = 4199;
const SETTLE_MS = 4000;

const ended = [];
process.on("exit", () => ended.forEach((end) => end()));
const sleep = (ms) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

async function serve() {
  const page = spawn(
    process.execPath,
    [join(import.meta.dirname, "preview-page.mjs"), String(PAGE_PORT)],
    {
      env: {
        ...process.env,
        PREVIEW_READABLE: "1",
        ...(values.many !== undefined && { PREVIEW_MANY: values.many }),
      },
      stdio: ["ignore", "pipe", "ignore"],
    },
  );
  ended.push(() => page.kill());
  for await (const chunk of page.stdout) {
    if (stripVTControlCharacters(String(chunk)).includes(`localhost:${PAGE_PORT}`)) {
      return `http://localhost:${PAGE_PORT}`;
    }
  }
  throw new Error("The page was not built");
}

async function openChrome() {
  const profile = mkdtempSync(join(tmpdir(), "page-cost-"));
  const chrome = spawn(
    process.env.CHROME ?? "google-chrome",
    [
      "--headless=new",
      "--no-sandbox",
      "--remote-debugging-port=0",
      `--user-data-dir=${profile}`,
      "about:blank",
    ],
    { stdio: ["ignore", "ignore", "pipe"] },
  );
  ended.push(() => chrome.kill("SIGKILL"));
  let said = "";
  for await (const chunk of chrome.stderr) {
    said += chunk;
    const address = /DevTools listening on (ws:\S+)/.exec(said)?.[1];
    if (address !== undefined) {
      return address;
    }
  }
  throw new Error(`Chrome did not start: ${said}`);
}

const base = values.url ?? (await serve());
const socket = new WebSocket(await openChrome());
await once(socket, "open");
const waiting = new Map();
const hearers = new Set();
let count = 0;
socket.addEventListener("message", ({ data }) => {
  const message = JSON.parse(data);
  if (message.id === undefined) {
    hearers.forEach((hear) => hear(message));
    return;
  }
  const { resolve, reject } = waiting.get(message.id);
  waiting.delete(message.id);
  if (message.error === undefined) {
    resolve(message.result);
  } else {
    reject(new Error(message.error.message));
  }
});
const send = (method, params = {}, sessionId) =>
  new Promise((resolve, reject) => {
    count += 1;
    waiting.set(count, { resolve, reject });
    socket.send(JSON.stringify({ id: count, method, params, sessionId }));
  });

const tally = (items) =>
  Object.entries(Object.groupBy(items, (item) => item))
    .map(([what, all]) => ({ what, times: all.length }))
    .toSorted((one, other) => other.times - one.times);
const sum = (events) => events.reduce((all, { dur = 0 }) => all + dur, 0) / 1000 / seconds;
const each = (events) => events.length / seconds;
const cpuSeconds = async () => {
  const { processInfo } = await send("SystemInfo.getProcessInfo");
  return processInfo.reduce((all, { cpuTime }) => all + cpuTime, 0);
};
const from = (frame) =>
  frame === undefined
    ? "?"
    : `${frame.functionName || "(anonymous)"} ${frame.url.split("/").at(-1)}:${frame.lineNumber}:${frame.columnNumber}`;

async function measure(screen) {
  const [path, ...rest] = screen.split(" => ");
  const script = rest.length > 0 ? rest.join(" => ") : undefined;
  const { targetId } = await send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
  const page = (method, params) => send(method, params, sessionId);
  const evaluate = async (expression) =>
    (await page("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })).result
      .value;
  const events = [];
  const requests = [];
  let received = 0;
  let isMeasuring = false;
  let done;
  const isDone = new Promise((resolve) => {
    done = resolve;
  });
  const hear = ({ method, params, sessionId: of }) => {
    if (method === "Tracing.dataCollected") {
      events.push(...params.value);
    } else if (method === "Tracing.tracingComplete") {
      done();
    } else if (of === sessionId && isMeasuring && method === "Network.requestWillBeSent") {
      requests.push(`${params.request.method} ${new URL(params.request.url).pathname}`);
    } else if (of === sessionId && isMeasuring && method === "Network.loadingFinished") {
      received += params.encodedDataLength;
    }
  };
  hearers.add(hear);
  await page("Emulation.setDeviceMetricsOverride", {
    width: values.wide ? 1280 : 402,
    height: values.wide ? 800 : 780,
    deviceScaleFactor: 2,
    mobile: !values.wide,
  });
  await page("Emulation.setTouchEmulationEnabled", { enabled: !values.wide });
  if (values.reduced) {
    await page("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-reduced-motion", value: "reduce" }],
    });
  }
  await page("Performance.enable");
  await page("Network.enable");
  await page("Page.enable");
  await page("Page.navigate", { url: /^(?:data|about|https?):/.test(path) ? path : base + path });
  await sleep(SETTLE_MS);
  if (script !== undefined) {
    await evaluate(script);
    await sleep(SETTLE_MS / 2);
  }
  if (values.hidden) {
    const { windowId } = await send("Browser.getWindowForTarget", { targetId });
    await send("Browser.setWindowBounds", { windowId, bounds: { windowState: "normal" } });
    await send("Browser.setWindowBounds", { windowId, bounds: { windowState: "minimized" } });
    for (const end = Date.now() + SETTLE_MS; ; await sleep(100)) {
      if ((await evaluate("document.visibilityState")) === "hidden") {
        break;
      }
      if (Date.now() > end) {
        throw new Error("The page did not notice that it was put away");
      }
    }
    await sleep(SETTLE_MS / 2);
  }
  const cpuBefore = await cpuSeconds();
  await sleep(seconds * 1000);
  const allCpu = ((await cpuSeconds()) - cpuBefore) * 1000;
  isMeasuring = true;
  await send("Tracing.start", {
    transferMode: "ReportEvents",
    traceConfig: {
      includedCategories: [
        "devtools.timeline",
        "disabled-by-default-devtools.timeline",
        "disabled-by-default-devtools.timeline.stack",
        "disabled-by-default-devtools.timeline.frame",
      ],
    },
  });
  await sleep(seconds * 1000);
  await send("Tracing.end");
  await isDone;
  isMeasuring = false;
  const { metrics } = await page("Performance.getMetrics");
  const metric = Object.fromEntries(metrics.map(({ name, value }) => [name, value]));
  const { frameTree } = await page("Page.getFrameTree");
  const endless = await evaluate(
    `document.getAnimations().filter((one) => one.playState === "running" && one.effect?.getComputedTiming().iterations === Infinity).length`,
  );
  hearers.delete(hear);
  await send("Target.closeTarget", { targetId });

  const ours = events.find(
    ({ name, args }) =>
      name === "UpdateLayoutTree" && args?.beginData?.frame === frameTree.frame.id,
  );
  const threads = new Map(
    events.flatMap(({ name, pid, tid, args }) =>
      name === "thread_name" ? [[`${pid} ${tid}`, args.name]] : [],
    ),
  );
  const pid =
    ours?.pid ??
    events.find(({ args }) => args?.data?.frame === frameTree.frame.id && args.data)?.pid;
  const main = events.filter(
    (event) => event.pid === pid && threads.get(`${event.pid} ${event.tid}`) !== "Compositor",
  );
  const named = (...names) => main.filter(({ name }) => names.includes(name));
  const drawn = events.filter((event) => event.pid === pid && event.name === "DrawFrame");
  const installs = new Map(
    main.flatMap(({ name, args }) =>
      name === "TimerInstall" || name === "RequestAnimationFrame"
        ? [[args.data.timerId ?? args.data.id, from(args.data.stackTrace?.[0])]]
        : [],
    ),
  );
  return {
    screen: screen.replace(/ => .*/s, " => …"),
    stylesPerSecond: each(named("UpdateLayoutTree")),
    layoutsPerSecond: each(named("Layout")),
    paintsPerSecond: each(named("Paint")),
    allCpuMsPerSecond: allCpu / seconds,
    drawnPerSecond: each(drawn),
    busyMsPerSecond: sum(named("RunTask")),
    scriptMsPerSecond: sum(named("FunctionCall", "EvaluateScript")),
    styleMsPerSecond: sum(named("UpdateLayoutTree")),
    layoutMsPerSecond: sum(named("Layout")),
    paintMsPerSecond: sum(named("Paint", "PrePaint")),
    timersPerSecond: each(named("TimerFire")),
    framesAskedPerSecond: each(named("FireAnimationFrame")),
    requestsPerMinute: each(requests) * 60,
    receivedKbPerMinute: ((received / seconds) * 60) / 1024,
    endlessAnimations: endless,
    nodes: metric.Nodes,
    listeners: metric.JSEventListeners,
    heapMb: metric.JSHeapUsedSize / 1024 / 1024,
    why: {
      timers: tally(
        named("TimerFire").map(({ args }) => installs.get(args.data.timerId) ?? "set before"),
      ),
      frames: tally(
        named("FireAnimationFrame").map(({ args }) => installs.get(args.data.id) ?? "set before"),
      ),
      requests: tally(requests),
    },
  };
}

const COLUMNS = [
  ["style/s", "stylesPerSecond"],
  ["layout/s", "layoutsPerSecond"],
  ["paint/s", "paintsPerSecond"],
  ["all cpu", "allCpuMsPerSecond"],
  ["drawn/s", "drawnPerSecond"],
  ["busy ms/s", "busyMsPerSecond"],
  ["script", "scriptMsPerSecond"],
  ["style", "styleMsPerSecond"],
  ["layout", "layoutMsPerSecond"],
  ["paint", "paintMsPerSecond"],
  ["timer/s", "timersPerSecond"],
  ["raf/s", "framesAskedPerSecond"],
  ["req/min", "requestsPerMinute"],
  ["kB/min", "receivedKbPerMinute"],
  ["endless", "endlessAnimations"],
  ["nodes", "nodes"],
  ["listen", "listeners"],
  ["heap MB", "heapMb"],
];
const WIDTH = 10;
console.log(`${"".padEnd(18)}${COLUMNS.map(([title]) => title.padStart(WIDTH)).join("")}`);
const results = [];
for (const screen of SCREENS) {
  const result = await measure(screen);
  results.push(result);
  const cells = COLUMNS.map(([, key]) => {
    const value = result[key];
    return (Number.isInteger(value) ? String(value) : value.toFixed(1)).padStart(WIDTH);
  });
  console.log(`${result.screen.slice(0, 17).padEnd(18)}${cells.join("")}`);
  for (const [kind, all] of Object.entries(result.why)) {
    for (const { what, times } of all.slice(0, 4)) {
      console.log(`    ${kind}: ${times} × ${what}`);
    }
  }
}
if (values.json !== undefined) {
  writeFileSync(values.json, JSON.stringify(results, null, 2));
}
process.exit(0);
