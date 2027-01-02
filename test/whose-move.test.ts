import { describe, expect, it } from "vite-plus/test";
import type { AgentRow } from "../clients/pi-roam/shared/agent-row.ts";
import { groupsOf } from "../clients/pi-roam/shared/agent-groups.ts";
import { rowsOf, withTurns } from "../clients/pi-roam/shared/chat-model.ts";
import { IDLE } from "../clients/pi-roam/shared/timeline.ts";
import type { TimelineEntry } from "../clients/pi-roam/shared/timeline.ts";
import { moveLine, moveOf } from "../clients/pi-roam/shared/whose-move.ts";

const DAY = 24 * 3_600_000;
const row = (more: Partial<AgentRow> = {}): AgentRow => ({
  id: "a",
  name: "A",
  task: "a",
  model: "m",
  status: "idle",
  pendingApprovals: 0,
  usageCost: 0,
  createdAt: 0,
  updatedAt: 0,
  ...more,
});
const line = (more: Partial<AgentRow>) => moveLine(moveOf(row(more), "UTC"));
const PULL = "https://github.com/ada/app/pull/41";
const schedule = (time: NonNullable<AgentRow["schedules"]>[number]["time"]) => [
  { id: "s", time, message: "go", nextAt: Date.UTC(2026, 11, 28, 9) },
];

describe("whose move it is", () => {
  it("is said in the same words for each state", () => {
    const activity = "Asks whether to merge";
    expect(line({ needsYou: "question", activity })).toBe("Needs you · Asks whether to merge");
    expect(line({ status: "waiting_approval", pendingApprovals: 1 })).toBe(
      "Needs you · waiting for your approval",
    );
    expect(line({ status: "running", activity: "Running the tests" })).toBe(
      "Working · Running the tests",
    );
    expect(line({ status: "running", retry: { at: 1, why: "Rate limited." } })).toBe(
      "Held up · Rate limited.",
    );
    expect(line({ watches: [PULL] })).toBe("Waiting for news of app#41");
    expect(line({ watches: ["runner:mac"] })).toBe("Waiting for the Mac");
    expect(line({ schedules: schedule({ once: 1 }) })).toBe("Waiting until Mon 28 Dec, 09:00");
    expect(
      moveLine(moveOf(row({ schedules: schedule({ once: 1 }) }), "UTC", Date.UTC(2026, 11, 28, 7))),
    ).toBe("Waiting until 09:00 today");
    expect(
      moveLine(
        moveOf(row({ schedules: schedule({ once: 1 }) }), "UTC", Date.UTC(2026, 11, 27, 23)),
      ),
    ).toBe("Waiting until 09:00 tomorrow");
    const [command] = schedule({ once: 1 });
    expect(command).toBeDefined();
    if (command !== undefined) {
      const left = { ...command, isCommand: true };
      expect(line({ schedules: [left] })).toBe("Waiting for a command");
      expect(line({ schedules: [{ ...left, doing: "Running the live tests" }] })).toBe(
        "Waiting · Running the live tests",
      );
    }
    if (command !== undefined) {
      const startedAt = Date.UTC(2026, 11, 28, 9, 1);
      expect(line({ schedules: [{ ...command, script: "npm run release", startedAt }] })).toBe(
        "Waiting for its script, running since Mon 28 Dec, 09:01",
      );
    }
    expect(line({ schedules: schedule({ everyMinutes: 120 }) })).toBe("Scheduled · Every 2 h");
    expect(line({ status: "failed", activity: "Overloaded" })).toBe("Failed · Overloaded");
    expect(line({ status: "stopped" })).toBe("Stopped");
    expect(line({ activity: "Found 3 hotels" })).toBe("Done · Found 3 hotels");
  });

  it("is the owner's while a question is open, whatever else the agent waits for", () => {
    expect(moveOf(row({ needsYou: "question", watches: [PULL] })).state).toBe("needsYou");
    expect(moveOf(row({ watches: [PULL], archivedAt: 1 })).state).toBe("done");
  });

  it("keeps a question in sight however old it is", () => {
    const [group] = groupsOf([row({ needsYou: "question" })], 30 * DAY);
    expect(group?.nodes).toHaveLength(1);
    expect(group?.resting).toHaveLength(0);
  });
});

it("shows an agent that was woken and had nothing to say as woken, without an answer", () => {
  const entries: Array<TimelineEntry> = [
    {
      id: 1,
      role: "user",
      source: "webhook",
      author: "GitHub",
      parts: [{ type: "text", text: `${PULL}: checks passed` }],
    },
    {
      id: 2,
      role: "assistant",
      parts: [{ type: "tool_call", callId: "c", name: "bash", arguments: { command: "gh" } }],
    },
    {
      id: 3,
      role: "tool",
      parts: [{ type: "tool_result", callId: "c", name: "bash", text: "ok", isError: false }],
    },
    { id: 4, role: "assistant", parts: [{ type: "text", text: "NO_REPLY" }] },
  ];
  const shown = withTurns(rowsOf(entries, IDLE), false);
  expect(shown.map(({ kind }) => kind)).toEqual(["event", "turn"]);
  const asked = withTurns(
    rowsOf(
      [
        { id: 1, role: "user", source: "user", parts: [{ type: "text", text: "Do it" }] },
        ...entries.slice(1),
      ],
      IDLE,
    ),
    false,
  );
  expect(asked.map(({ kind }) => kind)).toEqual(["message", "turn"]);
  expect(asked[1]).toMatchObject({ rows: [{ kind: "steps", steps: [{ kind: "call" }] }] });
});
