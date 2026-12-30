import { useMemo, useState } from "react";
import { isCostSource, sourceName } from "../src/cost-sources.ts";
import type { CostSource } from "../src/cost-sources.ts";
import { patchBills } from "./answers.ts";
import { api } from "./api.ts";
import { costText } from "./figure-text.ts";
import { ProjectDialog } from "./project-move.tsx";
import { projectRows, sourceRows, withCostProject } from "./usage-model.ts";
import type { Charge, Places, ProjectRow, Covered } from "./usage-model.ts";
import { Figures } from "./usage-table.tsx";

// agent-default (not a user rule): 2026-12-29 — rows before "Show all".
const DEAREST = 6;

/**
 * What each project cost: billed, and what its models would have cost without the subscriptions that cover them. What
 * has no project yet stands beside them under its own name, to be put in one.
 */
export function ProjectTable({
  charges,
  covered,
  places,
  onPick,
}: {
  charges: ReadonlyArray<Charge>;
  /** Left out when only a part of the bill is looked at, which models that a subscription covers are not in. */
  covered: ReadonlyArray<Covered> | undefined;
  places: Places;
  onPick: (project: string) => void;
}) {
  const [isWhole, setWhole] = useState(false);
  const { projects, others } = useMemo(
    () => projectRows(charges, covered, places),
    [charges, covered, places],
  );
  if (projects.length + others.length === 0) {
    return null;
  }
  const hasWorth = [...projects, ...others].some(({ worth }) => worth > 0);
  const line = ({ key, billed, worth }: ProjectRow) => (
    <tr key={key}>
      <th scope="row">
        <button type="button" className="link" onClick={() => onPick(key)}>
          {places.projectName(key)}
        </button>
        {isCostSource(key) && <ChooseProject source={key} places={places} />}
      </th>
      {hasWorth && <td>{worth === 0 ? "–" : costText(worth)}</td>}
      <td>{billed === 0 ? "–" : costText(billed)}</td>
    </tr>
  );
  return (
    <>
      <Figures>
        <thead>
          <tr>
            <th scope="col">Project</th>
            {hasWorth && <th scope="col">API price</th>}
            <th scope="col">Billed</th>
          </tr>
        </thead>
        {projects.length > 0 && <tbody>{projects.map(line)}</tbody>}
        {others.length > 0 && (
          <tbody>
            {projects.length > 0 && (
              <tr className="part">
                <th scope="colgroup" colSpan={hasWorth ? 3 : 2}>
                  Not in a project
                </th>
              </tr>
            )}
            {(isWhole ? others : others.slice(0, DEAREST)).map(line)}
          </tbody>
        )}
      </Figures>
      <ShowAll of={others.length} isWhole={isWhole} onPress={() => setWhole(true)} />
      {hasWorth && (
        <p className="quiet">
          API price is what the models would have cost without your subscriptions. It isn’t billed.
        </p>
      )}
    </>
  );
}

/** What no agent had, one by one, each to be put in a project. */
export function SourceTable({
  charges,
  places,
}: {
  charges: ReadonlyArray<Charge>;
  places: Places;
}) {
  const [isWhole, setWhole] = useState(false);
  const rows = sourceRows(charges);
  return rows.length === 0 ? null : (
    <>
      <Figures>
        <thead>
          <tr>
            <th scope="col">Not by an agent</th>
            <th scope="col">Billed</th>
          </tr>
        </thead>
        <tbody>
          {(isWhole ? rows : rows.slice(0, DEAREST)).map(({ key, cost }) => (
            <tr key={key}>
              <th scope="row">
                {sourceName(key)}
                <ChooseProject source={key} places={places} />
              </th>
              <td>{costText(cost)}</td>
            </tr>
          ))}
        </tbody>
      </Figures>
      <ShowAll of={rows.length} isWhole={isWhole} onPress={() => setWhole(true)} />
    </>
  );
}

function ShowAll({ of, isWhole, onPress }: { of: number; isWhole: boolean; onPress: () => void }) {
  return isWhole || of <= DEAREST ? null : (
    <button type="button" className="plain" onClick={onPress}>
      Show all {of}
    </button>
  );
}

function ChooseProject({ source, places }: { source: CostSource; places: Places }) {
  const [isOpen, setOpen] = useState(false);
  const current = places.homeOf(source)?.project;
  return (
    <>
      <button type="button" className="link quiet choose" onClick={() => setOpen(true)}>
        {current === undefined ? "Choose project" : "Change project"}
      </button>
      {isOpen && (
        <ProjectDialog
          title={`Project for ${sourceName(source)}`}
          act="Save"
          current={current}
          save={async (project) => {
            const { home } = await api.setCostProject(source, project?.id ?? null);
            patchBills((bills) => withCostProject(bills, source, project, home));
          }}
          onClose={() => setOpen(false)}
          note={() => "All of its cost counts there, past months too."}
        />
      )}
    </>
  );
}
