import { type JsonValue, plugin } from "@earendil-works/pi-roam/v1";
import type { EntryRendererProps } from "@earendil-works/pi-roam/v1/web/transcript";
import styles from "./agent-session.module.css";
import { type Row, sentRow } from "./chat-model.ts";
import { ChatRow } from "./chat-rows.tsx";

/** The Worker's own entry kind, `cloud.message`. */
export const MessageEntry = plugin("cloud").entry<JsonValue>("message");

const NOTHING_MORE = async () => [];

/** A message that reached the agent other than through Pi: from the web page, the CLI, Slack or another agent. */
export function CloudMessage({ entry, committed }: EntryRendererProps<JsonValue>) {
	const row: Row | undefined = committed === undefined ? undefined : sentRow(committed, entry.data);
	if (row === undefined || row.kind === "thought" || row.kind === "call") return null;
	const files = row.kind === "message" ? row.files : [];
	return (
		<div className={styles.sent}>
			{files.map((file) => (
				<span key={file.id} className={styles.file}>
					{file.name}
				</span>
			))}
			<ChatRow row={row} whole={NOTHING_MORE} />
		</div>
	);
}
