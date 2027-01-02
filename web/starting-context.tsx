import { useState } from "react";
import { groupsOf, sumOfParts } from "../src/context-parts.ts";
import type { PartKind, StartingContext } from "../src/context-parts.ts";
import { percentText } from "./figure-text.ts";
import { Figures } from "./usage-table.tsx";

const KIND_NAMES: Record<PartKind, string> = {
  platform: "Platform instructions",
  owner: "Your instructions",
  project: "Project",
  skills: "Skills",
  connections: "Connections",
  secrets: "Secrets",
  tools: "Tools",
  "connection tools": "Connection tools",
  message: "First message",
  cli: "Antigravity CLI’s own prompt and tools",
};

const PART_NAMES = new Map([
  ["preamble", "How the platform works"],
  ["working-ahead", "Working ahead"],
  ["owner-instructions", "Standing instructions"],
  ["how-your-owner-decides", "How you decide"],
  ["list of tools", "List of tools"],
  ["persistent_mode", "Persistent mode"],
  ["senders", "Who writes in this thread"],
  ["voice", "Voice"],
  ["note to the CLI", "Note to the Antigravity CLI"],
  ["project", "Repository and setup"],
]);

const whole = new Intl.NumberFormat("en");

const tokensText = (tokens: number, isCounted: boolean): string =>
  `${isCounted ? "" : "~"}${whole.format(tokens)}`;

export function StartingContextFigures({ start }: { start: StartingContext }) {
  const [open, setOpen] = useState<ReadonlySet<PartKind>>(new Set());
  const groups = groupsOf(start.parts);
  const estimated = sumOfParts(start.parts);
  const total = start.measured ?? estimated;
  const rest = start.measured === undefined ? 0 : start.measured - estimated;
  const shareOf = (tokens: number) => (total === 0 ? undefined : tokens / total);
  return (
    <section>
      <h3>Starting context</h3>
      <Figures>
        <thead>
          <tr>
            <th scope="col">First request</th>
            <th scope="col">Tokens</th>
            <th scope="col">Share</th>
          </tr>
        </thead>
        {groups.map(({ kind, parts, tokens }) => {
          const isOpen = open.has(kind);
          const isCounted = parts.every(({ byDifference }) => byDifference === true);
          const hasParts = parts.length > 1;
          return (
            <tbody key={kind}>
              <tr>
                <th scope="row">
                  {hasParts ? (
                    <button
                      type="button"
                      className="link"
                      aria-expanded={isOpen}
                      onClick={() =>
                        setOpen((before) => {
                          const after = new Set(before);
                          if (!after.delete(kind)) {
                            after.add(kind);
                          }
                          return after;
                        })
                      }
                    >
                      {KIND_NAMES[kind]} ({parts.filter(({ chars }) => chars > 0).length})
                    </button>
                  ) : (
                    KIND_NAMES[kind]
                  )}
                </th>
                <td>{tokensText(tokens, isCounted)}</td>
                <td>{percentText(shareOf(tokens))}</td>
              </tr>
              {isOpen &&
                parts.map((part) => (
                  <tr key={part.name} className="within">
                    <th scope="row">{PART_NAMES.get(part.name) ?? part.name}</th>
                    <td>{tokensText(part.tokens, false)}</td>
                    <td>{percentText(shareOf(part.tokens))}</td>
                  </tr>
                ))}
            </tbody>
          );
        })}
        <tbody>
          {start.pictures > 0 && (
            <tr>
              <th scope="row">
                {start.pictures === 1 ? "1 picture" : `${start.pictures} pictures`} in the first
                message
              </th>
              <td>Not estimated</td>
              <td>{percentText(undefined)}</td>
            </tr>
          )}
          {start.measured !== undefined && rest !== 0 && (
            <tr>
              <th scope="row">{rest > 0 ? "Unattributed" : "Overestimated"}</th>
              <td>{whole.format(Math.abs(rest))}</td>
              <td>{percentText(shareOf(Math.abs(rest)))}</td>
            </tr>
          )}
          <tr>
            <th scope="row">{start.measured === undefined ? "Total" : "Total, measured"}</th>
            <td>{tokensText(total, start.measured !== undefined)}</td>
            <td>{percentText(shareOf(total))}</td>
          </tr>
        </tbody>
      </Figures>
      <p className="quiet">
        {start.measured !== undefined && "The total is the provider’s count of the first request. "}
        Figures with ~ are estimated from each part’s length.
        {start.parts.some(({ kind }) => kind === "cli") &&
          " The Antigravity CLI’s share is the total minus the other parts."}
      </p>
    </section>
  );
}
