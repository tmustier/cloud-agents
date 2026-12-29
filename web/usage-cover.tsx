import { useState } from "react";
import { daysOf } from "../src/bills.ts";
import { Loading } from "./cloud.tsx";
import { dayText } from "./figure-text.ts";

// agent-default (not a user rule): 2026-12-29 — the widths of the rows that stand in for names, and how high the columns do, in percent.
const NAMES = [38, 56, 44, 50, 32];
const COLUMNS = [34, 46, 30, 58, 42, 66, 38];

/** Stands in for a table of what was billed until it is read. */
export function TableCover({ title }: { title: string }) {
  return (
    <table className="used" aria-hidden="true">
      <thead>
        <tr>
          <th scope="col">{title}</th>
          <th scope="col">Billed</th>
        </tr>
      </thead>
      <tbody>
        {NAMES.map((width) => (
          <tr key={width}>
            <th scope="row">
              <span className="ghost" style={{ inlineSize: `${width}%` }} />
            </th>
            <td>
              <span className="ghost" />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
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
  const days = daysOf(month, today);
  return (
    <div className="bills-cover">
      {!hasMonths && <span className="ghost months" aria-hidden="true" />}
      <div className="total" role="status">
        <Loading says={`Adding up ${name}…`} />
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
      </div>
      <TableCover title="Service" />
    </div>
  );
}
