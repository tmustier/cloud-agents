import type { SessionId } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { AgentConversation, type ImageReference } from "@earendil-works/pi-roam/v1/sessions";
import { ErrorLine, useAction, useHeld } from "@earendil-works/pi-roam/v1/web";
import { useEffect, useRef, useState } from "react";
import styles from "./agent-session.module.css";

const NO_READ = [] as const;

type Props = {
	readonly session: SessionId;
	readonly conversation: ConversationKey;
	readonly image: ImageReference;
	readonly name: string;
};

/** A message's picture, whose bytes the session has: the transcript only says where they are. */
export function Picture({ session, conversation, image, name }: Props) {
	const hold = useHeld(AgentConversation, { session, conversation }, NO_READ);
	const held = hold.kind === "ready" ? hold.held : undefined;
	const feed = held?.can.read;
	const { overlap, error } = useAction(held);
	const load = useRef(overlap);
	load.current = overlap;
	const [src, setSrc] = useState<string>();
	const { ref, mimeType, width, height } = image;
	useEffect(() => {
		if (feed === undefined) return;
		let made: string | undefined;
		let ended = false;
		void load
			.current((ctx) => feed.image(ref, ctx))
			.then((result) => {
				if (ended || result.kind !== "done") return;
				made = URL.createObjectURL(new Blob([Uint8Array.from(result.value)], { type: mimeType }));
				setSrc(made);
			});
		return () => {
			ended = true;
			if (made !== undefined) URL.revokeObjectURL(made);
		};
	}, [feed, ref, mimeType]);
	const problem = error ?? (hold.kind === "failed" ? hold.error : undefined);
	if (problem !== undefined) return <ErrorLine text={`${name}: ${problem}`} />;
	return (
		<a className={styles.picture} href={src} target="_blank" rel="noreferrer">
			<img alt={name} src={src} width={width ?? undefined} height={height ?? undefined} />
		</a>
	);
}
