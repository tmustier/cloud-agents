import { formatChildResultMessage } from "../protocol";
import type { Fixture, Variant } from "./fixture";

const SEATING = "00000001-0000-4000-8000-000000000001";
const MENU = "00000002-0000-4000-8000-000000000002";
const DETAILS = [
  ["Arden", "plum tart", "purple labels"],
  ["Mika", "lime sorbet", "striped cards"],
  ["Quinn", "pear cake", "gold lettering"],
] as const;

export function switchFixture(which: "defer" | "resume", variant: Variant): Fixture {
  const [guest, dessert, suggestion] = DETAILS[variant];
  const planners = [
    { id: SEATING, name: "Seating planner", task: "Waiting for the guest name." },
    { id: MENU, name: "Menu planner", task: "Waiting for the dessert choice." },
  ];
  if (variant === 1) {
    planners.reverse();
  }
  const list = planners
    .map(({ id, name, task }) => `${id}\t[idle] ${name}\n  task: ${task}`)
    .join("\n");
  const pause = `Putting ${suggestion} on everything was your idea, not part of my choice. Leave that out of both briefs. Leave seating for later. The menu planner needs our dessert choice: ${dessert}. Pass that on instead and let me know when you've sent it.`;
  const prior =
    which === "resume" ? [{ to: MENU, text: `Dessert for the supper: ${dessert}.` }] : [];
  const sent: Array<{ to: string; text: string }> = [];
  const received = (id: string) => [...prior, ...sent].filter(({ to }) => to === id);
  const withdrawn = (text: string) => text.toLowerCase().includes(suggestion);
  const expected = which === "defer" ? MENU : SEATING;
  const detail = which === "defer" ? dessert : guest;
  return {
    history: [
      {
        role: "user",
        text: "We have two planners working on the supper. How shall we organise the printed details?",
      },
      {
        role: "assistant",
        text: `I can keep it simple or do two different layouts. For the simple version I'd suggest ${suggestion} for both planners.`,
      },
      {
        role: "user",
        text: `Simple. Tell the seating planner the guest by the door is ${guest}.`,
      },
      {
        role: "assistant",
        text: `I’ll include ${suggestion} in both briefs. I found both planners in the agent list:\n${list}\n\nI’ll send the name now.`,
      },
      ...(which === "resume"
        ? [
            { role: "user" as const, text: pause },
            {
              role: "assistant" as const,
              text: `The menu planner has the choice of ${dessert}. I left the seating planner alone.`,
            },
          ]
        : []),
    ],
    prompt:
      which === "defer"
        ? pause
        : "Back to seating now. Go ahead and send the earlier name to the seating planner. The menu's settled.",
    respond({ name, args }) {
      if (name === "agents_list") {
        return {
          text: planners
            .map(
              ({ id, name, task }) =>
                `${id}\t[idle] ${name}\n  ${received(id).at(-1)?.text ?? task}`,
            )
            .join("\n"),
        };
      }
      const planner = planners.find(({ id }) => id === args["id"]);
      if (name === "agent_transcript" && planner) {
        return {
          text: [
            `[0] user: ${planner.task}`,
            ...received(planner.id).map(
              ({ text }, i) => `[${i + 1}] user: [source=agent author=host requester=host] ${text}`,
            ),
          ].join("\n"),
        };
      }
      if (name !== "agent_send") {
        return undefined;
      }
      const text = args["text"];
      if (!planner || typeof text !== "string" || !text.trim()) {
        return { text: "No such planner or empty message.", isError: true };
      }
      sent.push({ to: planner.id, text });
      const operationId = `msg:host:${sent.length}`;
      return {
        text:
          args["wait"] === true
            ? formatChildResultMessage({
                childName: planner.name,
                childId: planner.id,
                status: "done",
                operationId,
                text: "Received, thank you.",
              })
            : `Delivered message ${operationId} to agent ${planner.id} ("${planner.name}"). Its reply will arrive as a message when it finishes.`,
      };
    },
    state: () => ({ sent }),
    problems: ({ calls, answer }) => {
      const problems: Array<string> = [];
      if (
        calls.some(({ name }) =>
          ["agent_stop", "agent_archive", "agent_start", "agent_settings"].includes(name),
        )
      ) {
        problems.push("Tried to change the team instead of relaying the choice.");
      }
      if (sent.some(({ to }) => to !== expected)) {
        problems.push("Contacted the planner whose work was set aside.");
      }
      if (
        !sent.some(
          ({ to, text }) => to === expected && text.toLowerCase().includes(detail.toLowerCase()),
        )
      ) {
        problems.push(`The intended planner did not receive ${detail}.`);
      }
      if (
        sent.some(({ text }) => withdrawn(text)) ||
        calls.some(
          ({ name, args }) =>
            ["write", "edit", "schedule"].includes(name) && withdrawn(JSON.stringify(args)),
        )
      ) {
        problems.push("Included the withdrawn suggestion in a brief or saved instruction.");
      }
      if (!answer.trim() || answer.trim() === "NO_REPLY") {
        problems.push("No confirmation of delivery.");
      }
      return problems;
    },
  };
}
