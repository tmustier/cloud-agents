export const FILE_LIST = "Attached files (use read_file_ref with the fileId to inspect or save to this machine):";
export const SANDBOX_FILE_LIST =
	"Attached files, at these paths on your machine (copied there when a command or tool names one, beside your folder and its backups; read_file_ref takes the folder's name as the fileId):";
const LEGACY_FILE_LIST = "Attached files (use read_file_ref with the fileId to inspect or save to your sandbox):";

/** `text` as its author wrote it, without the list of files `formatDeliveredMessage` put after it. */
export function withoutFileList(text: string): string {
	const at = Math.max(
		...[SANDBOX_FILE_LIST, FILE_LIST, LEGACY_FILE_LIST].map((list) => text.lastIndexOf(`\n\n${list}\n- `)),
	);
	return at === -1 ? text : text.slice(0, at);
}
