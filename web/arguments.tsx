/** What a tool is given, name by name. */
export function Arguments({ of }: { of: ReadonlyArray<readonly [name: string, value: string]> }) {
  return of.map(([name, value]) => (
    <div key={name}>
      <span className="quiet">{name}</span>
      <pre className="code">{value}</pre>
    </div>
  ));
}
