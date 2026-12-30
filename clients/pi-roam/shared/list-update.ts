/** A full snapshot except when `delta` is true. An empty delta retains the array and all its rows. */
export type ListUpdate<Row> = {
	agents: Row[];
	cursor?: string;
	delta?: boolean;
	removed?: string[];
	replaceShared?: boolean;
};

type Row = { readonly id: string; readonly createdAt: number; readonly access?: string | undefined };

/** Own rows before shared ones, newest first, with coincident starts in the same order on every replica. */
export function listOrder(a: Row, b: Row): number {
	return (
		Number(a.access !== undefined) - Number(b.access !== undefined) ||
		b.createdAt - a.createdAt ||
		(a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
	);
}

export function updateRows<T extends Row>(before: T[] | undefined, update: ListUpdate<T>): T[] {
	if (before === undefined) return update.agents;
	const { agents, removed, replaceShared } = update;
	if (!update.delta) {
		const known = new Map(before.map((row) => [row.id, row]));
		let unchanged = before.length === agents.length;
		const next = agents.map((row, index) => {
			const old = known.get(row.id);
			const same = old !== undefined && JSON.stringify(row) === JSON.stringify(old);
			unchanged &&= same && old === before[index];
			return same ? old : row;
		});
		return unchanged ? before : next;
	}
	if (!agents.length && !removed?.length && !replaceShared) return before;
	const changed = new Map(agents.map((row) => [row.id, row]));
	const gone = new Set(removed);
	const next: T[] = [];
	for (const row of before) {
		if (gone.has(row.id) || (replaceShared && row.access !== undefined)) continue;
		const fresh = changed.get(row.id);
		if (fresh !== undefined) changed.delete(row.id);
		next.push(fresh ?? row);
	}
	if (changed.size > 0) {
		next.push(...changed.values());
		next.sort(listOrder);
	}
	return next;
}
