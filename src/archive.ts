type Resources = {
  id: string;
  schedules?: ReadonlyArray<{ id: string }> | undefined;
  watches?: ReadonlyArray<string> | undefined;
  portals?: ReadonlyArray<{ port: number }> | undefined;
};

/** What would end for good if the family were archived, identified so an old press can't end a new watch or schedule. */
export function archiveEnds(family: ReadonlyArray<Resources>): Array<string> {
  return family.flatMap(({ id, schedules = [], watches = [], portals = [] }) => [
    ...schedules.map((schedule) => `schedule:${id}:${schedule.id}`),
    ...watches.map((url) => `watch:${id}:${url}`),
    ...portals.map(({ port }) => `portal:${id}:${port}`),
  ]);
}

export function addedSince(known: ReadonlyArray<string>, current: ReadonlyArray<string>): boolean {
  const before = new Set(known);
  return current.some((key) => !before.has(key));
}
