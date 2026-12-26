import type { ReactNode } from "react";
import { costText, countText, percentText } from "./figure-text.ts";
import { cachedShare, tokensOf } from "./usage-model.ts";
import type { Share } from "./usage-model.ts";

/** What each of `rows` used, named by `nameOf`. */
export function UsageTable({
  title,
  rows,
  nameOf,
  requestsOf,
}: {
  title: string;
  rows: ReadonlyArray<Share>;
  nameOf: (key: string) => ReactNode;
  requestsOf?: (key: string) => number;
}) {
  return (
    <table className="used">
      <thead>
        <tr>
          <th scope="col">{title}</th>
          {requestsOf !== undefined && <th scope="col">Requests</th>}
          <th scope="col">Tokens</th>
          <th scope="col" className="cached">
            Cached
          </th>
          <th scope="col">Cost</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.key}>
            <th scope="row">{nameOf(row.key)}</th>
            {requestsOf !== undefined && (
              <td>{requestsOf(row.key) === 0 ? "–" : countText(requestsOf(row.key))}</td>
            )}
            <td>{countText(tokensOf(row))}</td>
            <td className="cached">{percentText(cachedShare(row))}</td>
            <td>{costText(row.cost)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
