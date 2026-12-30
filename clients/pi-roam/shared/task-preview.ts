// agent-default (not a user rule): 2026-12-30 — the start of a long task stays searchable without a connection.
const PREFIX = 300;

/** Keeps the beginning of a long task and a change token for searches beyond it. */
export function compactTask<Row extends { task: string }>(
	row: Row,
): Row & { readonly taskVersion?: number | undefined } {
	const { task } = row;
	if (task.length <= PREFIX) return row;
	let end = 0;
	for (const character of task) {
		end += character.length;
		if (end >= PREFIX) break;
	}
	if (end === task.length) return row;
	let taskVersion = 0;
	for (let i = 0; i < task.length; i++) taskVersion = (Math.imul(31, taskVersion) + task.charCodeAt(i)) | 0;
	return { ...row, task: task.slice(0, end), taskVersion };
}
