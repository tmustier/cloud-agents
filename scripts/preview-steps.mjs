import { stepFacts } from "../src/step-facts.ts";

const SECOND = 1000;

/** An answer of the model with the steps it took: `[thinking, ...[tool, arguments, result, more]]`. */
function worked(id, at, [thought, ...steps], words) {
  const call = (index) => `${id}-${index}`;
  return [
    {
      id,
      role: "assistant",
      at,
      parts: [
        ...(thought === undefined ? [] : [{ type: "thinking", text: thought }]),
        ...(words === undefined ? [] : [{ type: "text", text: words }]),
        ...steps.map(([name, args], index) => ({
          type: "tool_call",
          callId: call(index),
          name,
          arguments: args,
        })),
      ],
    },
    {
      id: id + 1,
      role: "tool",
      at: at + 2 * SECOND,
      parts: steps.map(([name, , text, more], index) => ({
        type: "tool_result",
        callId: call(index),
        name,
        text,
        isError: false,
        ...more,
      })),
    },
  ];
}

const failedWith = (text, code) => [
  `${text}\n\n<harness>\n[error] Command exited with code ${code}\n</harness>`,
  { isError: true, durationMs: 1400 },
];
const source = (lines) =>
  Array.from(
    { length: lines },
    (_, at) =>
      `export const part${at} = lazy(() => import("./parts/part-${at}.tsx")); // shown once it is asked for`,
  ).join("\n");
const PATCH = `@@ -1,7 +1,8 @@
 import { createRoot } from "react-dom/client";
-import { Charts } from "./charts.tsx";
-import { Radar } from "./radar.tsx";
+import { lazy } from "react";
 import { App } from "./app.tsx";
+
+const Charts = lazy(() => import("./charts.tsx"));
+const Radar = lazy(() => import("./radar.tsx"));
 
 createRoot(root).render(<App charts={Charts} radar={Radar} />);
`;

const SCRIPT = `// Checking who waits for a faster start
const { issues } = JSON.parse(await tools.linear.list_issues({ query: "slow start", state: "open" }));
const asked = await Promise.all(
  issues.map(({ id }) => tools.linear.list_comments({ issueId: id })),
);
const people = new Set(asked.flatMap((one) => JSON.parse(one).comments.map(({ user }) => user)));
await tools.bash({ command: "git log --since=2026-12-01 --format=%an | sort -u", doing: "Listing who changed it" });
return { issues: issues.map(({ id }) => id), waiting: [...people] };`;

const scriptCall = (index, name, args, more) => ({
  callId: `script/c${index}`,
  name,
  arguments: args,
  status: "done",
  durationMs: 340,
  ...more,
});
const SCRIPT_CALLS = [
  scriptCall(1, "linear__list_issues", { query: "slow start", state: "open" }),
  ...["WEA-42", "WEA-57", "WEA-61"].map((issueId, index) =>
    scriptCall(index + 2, "linear__list_comments", { issueId }),
  ),
  scriptCall(
    5,
    "linear__list_comments",
    { issueId: "WEA-70" },
    { status: "failed", error: "Linear answered 404: no issue WEA-70" },
  ),
  scriptCall(6, "bash", {
    command: "git log --since=2026-12-01 --format=%an | sort -u",
    doing: "Listing who changed it",
  }),
];

export const stepsOfWork = (first, start) => {
  const at = (minute) => start + minute * 60 * SECOND;
  return [
    ...worked(
      first,
      at(0),
      [
        "**Finding what loads first**\n\nThe app opens slowly on a phone. Before changing anything I want to know what the first page load brings along: probably the charts and the radar map, which most people never open. Let me look at the entry file and the build's own report of what ends up in which chunk, and then decide whether to split by screen or by library.",
        [
          "bash",
          {
            command: "cd /workspace/weather-app && git log --oneline | head -5",
            doing: "Reading recent changes",
          },
          "1f0c2ab Alert an hour earlier\n77ab012 Radar legend\n0b1c9de Update the map library",
        ],
        [
          "read",
          { path: "/workspace/weather-app/src/main.tsx", offset: "1", limit: "40" },
          source(12),
        ],
        ["read", { path: "/workspace/weather-app/src/app.tsx" }, source(30)],
        ["read", { path: "/workspace/weather-app/src/charts.tsx" }, source(44)],
        ["bash", { command: String.raw`rg -n "import\(" src` }, ...failedWith("", 1)],
        [
          "bash",
          {
            command: "cd /workspace/weather-app && npx vite build --report 2>&1 | tail -400",
            doing: "Building with a size report",
          },
          source(540),
          { durationMs: 48_000 },
        ],
      ],
      "Nothing is split yet: the charts and the radar map are in the first file, 840 KB of its 1.1 MB.",
    ),
    ...worked(
      first + 2,
      at(3),
      [
        "Lazy parts need a boundary with a fallback of the same height, or the page jumps.",
        ["edit", { path: "/workspace/weather-app/src/main.tsx" }, "Edited.", { patch: PATCH }],
        [
          "write",
          { path: "/workspace/weather-app/src/parts/loading-place.tsx", content: source(18) },
          "Wrote 18 lines.",
        ],
        [
          "bash",
          { command: "npm test 2>&1 | tail -6", doing: "Running the tests" },
          " Test Files  1 failed | 11 passed (12)\n      Tests  2 failed | 93 passed (95)\n",
          { durationMs: 21_000 },
        ],
        [
          "bash",
          { command: "npx tsc --noEmit -p .", doing: "Checking the types" },
          ...failedWith(
            "src/main.tsx(4,7): error TS2322: Type 'LazyExoticComponent' is not assignable to type 'Part'.",
            2,
          ),
        ],
      ],
      "Both failures are mine: the test renders without a boundary.",
    ),
    ...worked(first + 4, at(6), [
      undefined,
      ["edit", { path: "/workspace/weather-app/src/app.test.tsx" }, "Edited.", { patch: PATCH }],
      [
        "bash",
        { command: "npm test 2>&1 | tail -6", doing: "Running the tests" },
        " Test Files  12 passed (12)\n      Tests  95 passed (95)\n",
        { durationMs: 22_000 },
      ],
      [
        "codemode",
        { code: SCRIPT },
        'Script completed\nWall time 1.9 seconds\nOutput:\n\n{"issues":["WEA-42","WEA-57","WEA-61"],"waiting":["Ada","Jun","Mette"]}',
        { durationMs: 1900, calls: SCRIPT_CALLS },
      ],
      [
        "linear__save_issue",
        { id: "WEA-42", state: "In Review" },
        '{"id":"WEA-42","state":"In Review","url":"https://linear.app/weather/issue/WEA-42"}',
      ],
      [
        "bash",
        {
          command:
            'git add -A && git commit -qm "Load charts and radar when they open" && git push -u origin faster-start && gh pr create --fill',
          doing: "Opening a pull request",
        },
        "To github.com:acme/weather-app.git\n * [new branch]      faster-start -> faster-start\nhttps://github.com/acme/weather-app/pull/41\n",
        { durationMs: 6000 },
      ],
    ]),
  ];
};

// agent-default (not a user rule): 2027-01-02 — as `BRIEF_TEXT` of src/timeline-view.ts, which only the Worker can import.
const BRIEF = 300;
const READ = new Set(["send_file", "ui", "show_map", "show_change", "ask_owner", "agent_start"]);

/** Entries as the Worker sends them for `?steps=brief`. */
export function briefly(entries) {
  const calls = new Map();
  return entries.map((entry) => ({
    ...entry,
    parts: entry.parts.map((part) => {
      if (part.type === "thinking" && part.text.length > BRIEF) {
        return { ...part, text: part.text.slice(0, BRIEF), brief: true };
      }
      if (part.type === "tool_call") {
        calls.set(part.callId, part);
        const isLong = Object.values(part.arguments).some((text) => text.length > BRIEF);
        return isLong && !READ.has(part.name)
          ? {
              ...part,
              arguments: Object.fromEntries(
                Object.entries(part.arguments).map(([name, text]) => [name, text.slice(0, BRIEF)]),
              ),
              brief: true,
            }
          : part;
      }
      if (part.type !== "tool_result") {
        return part;
      }
      const facts = stepFacts(calls.get(part.callId), part.name, part);
      if (part.calls !== undefined) {
        const { calls: made, ...rest } = part;
        return { ...rest, text: "", brief: true, facts: { ...facts, calls: made.length } };
      }
      const isLong = part.text.length > BRIEF || (part.patch?.length ?? 0) > BRIEF;
      return isLong && !READ.has(part.name)
        ? { ...part, text: "", ...(part.patch !== undefined && { patch: "" }), brief: true, facts }
        : { ...part, facts };
    }),
  }));
}
