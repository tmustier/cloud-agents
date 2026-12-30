import { type JsonValue, plugin } from "@earendil-works/pi-roam/v1";
import type { ImageReference } from "@earendil-works/pi-roam/v1/sessions";
import type { EntryRendererProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { type Row, sentRow } from "../shared/chat-model.ts";
import { ChatRow } from "./chat-rows.tsx";
import styles from "./cloud-message.module.css";
import { Picture } from "./pictures.tsx";

/** The Worker's own entry kind, `cloud.message`. */
export const MessageEntry = plugin("cloud").entry<JsonValue>("message");

const NOTHING_MORE = async () => [];

/** A message that reached the agent other than through Pi: from the web page, the CLI, Slack or another agent. */
export function CloudMessage({ entry, committed, session, conversation }: EntryRendererProps<JsonValue>) {
	const row: Row | undefined = committed === undefined ? undefined : sentRow(committed, entry.data);
	if (row === undefined || row.kind === "thought" || row.kind === "call") return null;
	const images = imagesOf(committed?.model?.[0]?.content);
	const files = row.kind === "message" ? row.files : [];
	const pictures = files.filter((file) => file.contentType.startsWith("image/"));
	// A picture too large for the model is only a file, and then nothing says which one it was.
	const allShown = pictures.length === images.length;
	const named = allShown ? files.filter((file) => !pictures.includes(file)) : files;
	return (
		<div className={styles.sent}>
			{images.map((image, index) => (
				<Picture
					// biome-ignore lint/suspicious/noArrayIndexKey: a sent message's pictures never change.
					key={index}
					session={session}
					conversation={conversation}
					image={image}
					name={(allShown ? pictures[index]?.name : undefined) ?? ""}
				/>
			))}
			{named.map((file) => (
				<span key={file.id} className={styles.file}>
					{file.name}
				</span>
			))}
			<ChatRow row={row} whole={NOTHING_MORE} />
		</div>
	);
}

/** Pi's feed has a reference where the entry has a picture's bytes. */
function imagesOf(content: unknown): readonly ImageReference[] {
	return Array.isArray(content) ? content.filter((part): part is ImageReference => part?.type === "image") : [];
}
