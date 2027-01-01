import { useState } from "react";
import { sumOfMisses } from "../src/cache-misses.ts";
import type { MissReport, WarmRow } from "../src/cache-misses.ts";
import type { WarmRule } from "../src/keep-warm.ts";
import { WarmthSetting } from "./cost-settings.tsx";
import { costText, percentText } from "./figure-text.ts";
import { Figures } from "./usage-table.tsx";

/** What projects are called, and the one shown alone. */
export type WarmProjects = {
  nameOf: (row: WarmRow) => string;
  nameOfNone: string;
  only: string | undefined;
};

const MESSAGES = { 1: "1 message", 2: "2–5 messages", 6: "6+ messages" } as const;

const costOf = (rows: ReadonlyArray<WarmRow>, kind: WarmRow["kind"]): number =>
  sumOfMisses(rows.filter((row) => row.kind === kind)).cost;
const netOf = (rows: ReadonlyArray<WarmRow>): number =>
  costOf(rows, "saved") - costOf(rows, "renewed");
const netText = (net: number): string => (net < 0 ? `−${costText(-net)}` : costText(net));

const pausesOf = (rules: ReadonlyArray<WarmRule>): number =>
  rules.reduce((sum, { pauses }) => sum + pauses, 0);
const returnText = ({ pauses, back }: WarmRule): string =>
  `${percentText(pauses === 0 ? undefined : back / pauses)} came back`;

/** Such as "2–10 h"; an hour is what the cache lasts by itself. */
function hoursText(rules: ReadonlyArray<WarmRule>): string {
  const hours = rules.flatMap((one) => (one.hours > 1 ? [Math.round(one.hours)] : []));
  const [least, most] = [Math.min(...hours), Math.max(...hours)];
  return hours.length === 0 ? "–" : least === most ? `${most} h` : `${least}–${most} h`;
}

/** Whether resting agents' chats stay in Claude's cache, what that saved, and for how long it is done where. */
export function Warming({
  warm: { isOn, rules },
  rows,
  period,
  projects,
}: {
  warm: NonNullable<MissReport["warm"]>;
  rows: ReadonlyArray<WarmRow>;
  /** Such as "in the last 7 days". */
  period: string;
  /** Undefined until it is known which agent used what. */
  projects: WarmProjects | undefined;
}) {
  const spent = costOf(rows, "renewed");
  const net = netOf(rows);
  return (
    <>
      <h2>Cache warming</h2>
      <WarmthSetting isOn={isOn} />
      <p className="total">
        {spent === 0 ? (
          `Nothing was warmed ${period}.`
        ) : (
          <>
            <strong>{costText(Math.abs(net))}</strong> {net < 0 ? "lost" : "saved"} {period}
            <span className="quiet">
              Warming cost {costText(spent)} and saved {costText(costOf(rows, "saved"))}, at API
              prices.
            </span>
          </>
        )}
      </p>
      {projects !== undefined && (
        <WarmTable rules={isOn ? rules : []} rows={rows} projects={projects} />
      )}
    </>
  );
}

function WarmTable({
  rules,
  rows,
  projects: { nameOf, nameOfNone, only },
}: {
  rules: ReadonlyArray<WarmRule>;
  rows: ReadonlyArray<WarmRow>;
  projects: WarmProjects;
}) {
  const [open, setOpen] = useState<string>();
  const rulesAt = Map.groupBy(rules, ({ project }) => project ?? nameOfNone);
  const rowsAt = Map.groupBy(rows, nameOf);
  const lines = [...new Set([...rowsAt.keys(), ...rulesAt.keys()])]
    .flatMap((name) =>
      only === undefined || name === only
        ? [{ name, rules: rulesAt.get(name) ?? [], net: netOf(rowsAt.get(name) ?? []) }]
        : [],
    )
    .toSorted((a, b) => b.net - a.net || pausesOf(b.rules) - pausesOf(a.rules));
  if (lines.length === 0) {
    return null;
  }
  return (
    <>
      <Figures>
        <thead>
          <tr>
            <th scope="col">Project</th>
            {rules.length > 0 && <th scope="col">Warmed for</th>}
            <th scope="col">Saved</th>
          </tr>
        </thead>
        {lines.map(({ name, rules: own, net }) => (
          <tbody key={name}>
            <tr>
              <th scope="row">
                {own.length === 0 ? (
                  name
                ) : (
                  <button
                    type="button"
                    className="link"
                    aria-expanded={open === name}
                    onClick={() => setOpen(open === name ? undefined : name)}
                  >
                    {name}
                  </button>
                )}
              </th>
              {rules.length > 0 && <td>{hoursText(own)}</td>}
              <td>{netText(net)}</td>
            </tr>
            {open === name &&
              own.map((rule) => (
                <tr key={`${rule.isHelper} ${rule.turns}`} className="within">
                  <th scope="row">
                    {rule.isHelper ? "Helpers" : "Yours"}, {MESSAGES[rule.turns]}:{" "}
                    {returnText(rule)}
                  </th>
                  <td>{hoursText([rule])}</td>
                  <td />
                </tr>
              ))}
          </tbody>
        ))}
      </Figures>
      {rules.length > 0 && (
        <p className="quiet">
          Warming time is set daily, based on how many agents resumed in time over the last four
          weeks.
        </p>
      )}
    </>
  );
}
