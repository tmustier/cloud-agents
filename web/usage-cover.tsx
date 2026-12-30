import { useState } from "react";
import { daysOf } from "../src/bills.ts";
import { Loading } from "./cloud.tsx";
import { dayText } from "./figure-text.ts";
import { Figures } from "./usage-table.tsx";

// agent-default (not a user rule): 2026-12-29 — the widths of the rows that stand in for names, and how high the columns do, in percent.
const NAMES = [38, 56, 44, 50, 32];
const COLUMNS = [34, 46, 30, 58, 42, 66, 38];

/** Stands in for a table of what was billed or used until it is read. */
export function TableCover({
  title,
  columns = ["Billed"],
}: {
  title: string;
  columns?: ReadonlyArray<string>;
}) {
  return (
    <Figures isCover>
      <thead>
        <tr>
          <th scope="col">{title}</th>
          {columns.map((name) => (
            <th key={name} scope="col">
              {name}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {NAMES.map((width) => (
          <tr key={width}>
            <th scope="row">
              <span className="ghost" style={{ inlineSize: `${width}%` }} />
            </th>
            {columns.map((name) => (
              <td key={name}>
                <span className="ghost" />
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </Figures>
  );
}

/** Stands in for a total and the columns of its days. */
function DaysCover({
  says,
  days,
  hasLegend = false,
}: {
  /** Undefined where something above says that it loads. */
  says: string | undefined;
  days: ReadonlyArray<string>;
  hasLegend?: boolean;
}) {
  return (
    <>
      <div className="total" role="status">
        {says === undefined ? <span className="ghost" /> : <Loading says={says} />}
        <span className="ghost" aria-hidden="true" />
      </div>
      <div className="daily" aria-hidden="true">
        <div className="days">
          {days.map((day, index) => (
            <span key={day}>
              <span
                className="ghost"
                style={{ blockSize: `${COLUMNS[index % COLUMNS.length]}%` }}
              />
            </span>
          ))}
        </div>
        <div className="ends quiet">
          <span>{dayText(days[0] ?? "")}</span>
          <span>{dayText(days.at(-1) ?? "")}</span>
        </div>
        {hasLegend && (
          <p className="legend">
            <span>
              <span className="ghost" />
            </span>
          </p>
        )}
      </div>
    </>
  );
}

/** Stands in for the bills of `month` until they are read, laid out as they will be. */
export function BillsCover({
  month,
  name,
  hasMonths,
}: {
  month: string;
  name: string;
  /** Whether the months to choose from already stand above. */
  hasMonths: boolean;
}) {
  const [today] = useState(() => new Date().toISOString().slice(0, 10));
  return (
    <div className="report-cover">
      {!hasMonths && <span className="ghost months" aria-hidden="true" />}
      <DaysCover says={`Adding up ${name}…`} days={daysOf(month, today)} />
      <TableCover title="Project" />
    </div>
  );
}

/** Stands in for what the agents used in the last `count` days until it is read, laid out as it will be. */
export function UsageCover({
  count,
  isWhole = false,
}: {
  count: number;
  /** Whether it stands in for the title and the choice of days too. */
  isWhole?: boolean;
}) {
  const [now] = useState(Date.now);
  const days = Array.from({ length: count }, (_, index) =>
    new Date(now - (count - 1 - index) * 86_400_000).toISOString().slice(0, 10),
  );
  return (
    <div className="report-cover usage-cover">
      {isWhole && (
        <>
          <span className="ghost title" />
          <span className="ghost months" />
        </>
      )}
      <DaysCover says={isWhole ? undefined : `Adding up ${count} days…`} days={days} hasLegend />
      <TableCover title="Model" columns={["Share", "API price"]} />
    </div>
  );
}
