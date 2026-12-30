import { Button } from "@earendil-works/elanor-react";
import { ErrorLine, useAction, useMessages } from "@earendil-works/pi-roam/v1/web";
import { useEffect, useRef, useState } from "react";
import type { SessionAgent } from "../cloud/contract.web.ts";
import { messages } from "./messages.ts";
import { type SentFile, showsAs } from "./sent-file.ts";
import styles from "./tool-cards.module.css";

type Use = NonNullable<SessionAgent["use"]>;
type From = { readonly use: Use; readonly pi: SessionAgent["pi"]; readonly agent: string; readonly file: SentFile };

// The Worker's `CHANNEL` (src/live-page.ts): what a page it framed says to the conversation around it.
const CHANNEL = "cloud-agents/live-page";

/** This Pi's address for the file, which lasts an hour: asked for when it shows. */
function useAddress({ use, pi, agent, file }: From, as?: "page") {
	const { overlap, error } = useAction();
	const load = useRef(overlap);
	load.current = overlap;
	const [url, setUrl] = useState<string>();
	const { id } = file;
	useEffect(() => {
		let left = false;
		void load
			.current((ctx) => use.fileUrl({ workspace: pi, agent, id, ...(as === undefined ? {} : { as }) }, ctx))
			.then((result) => {
				if (!left && result.kind === "done") setUrl(result.value.url);
			});
		return () => {
			left = true;
		};
	}, [use, pi, agent, id, as]);
	return { url, error };
}

/** A file an agent sent, as the conversation shows it: a picture, a recording, a page to use, or nothing for others. */
export function SentView({ of, file }: { readonly of: SessionAgent; readonly file: SentFile }) {
	const as = showsAs(file);
	if (of.use === undefined || as === "name") return null;
	const from = { use: of.use, pi: of.pi, agent: of.agent, file };
	return as === "page" ? <Page {...from} /> : <Media {...from} as={as} />;
}

function Media({ as, ...from }: From & { readonly as: "picture" | "video" }) {
	const { url, error } = useAddress(from);
	const { name } = from.file;
	if (error !== undefined) return <ErrorLine text={`${name}: ${error}`} />;
	if (url === undefined) return null;
	return as === "video" ? (
		// biome-ignore lint/a11y/useMediaCaption: an agent's recording of a screen has no speech to caption.
		<video className={styles.picture} src={url} controls playsInline />
	) : (
		<a href={url} target="_blank" rel="noreferrer">
			<img className={styles.picture} alt={name} src={url} />
		</a>
	);
}

/** Pi's theme puts a chosen look on the root (`data-color-scheme`, its chrome plugin's); without one the system's holds. */
function scheme(): "light" | "dark" {
	const chosen = document.documentElement.dataset.colorScheme;
	if (chosen === "light" || chosen === "dark") return chosen;
	return matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

function Page(from: From) {
	const { t } = useMessages(messages);
	const { use, agent, file } = from;
	const { url, error } = useAddress(from, "page");
	const frame = useRef<HTMLIFrameElement>(null);
	const [height, setHeight] = useState<number>();
	const [answer, setAnswer] = useState("");
	const send = useAction();
	useEffect(() => {
		const hear = ({ source, data }: MessageEvent) => {
			if (source !== frame.current?.contentWindow || data?.channel !== CHANNEL) return;
			if (data.kind === "height" && typeof data.height === "number") setHeight(data.height);
			if (data.kind === "answer" && typeof data.text === "string") setAnswer(data.text.trim());
		};
		addEventListener("message", hear);
		return () => removeEventListener("message", hear);
	}, []);
	if (error !== undefined) return <ErrorLine text={`${file.name}: ${error}`} />;
	if (url === undefined) return null;
	return (
		<>
			<iframe
				ref={frame}
				className={styles.frame}
				style={height === undefined ? undefined : { blockSize: height }}
				name={scheme()}
				sandbox="allow-scripts"
				src={url}
				title={file.name}
			/>
			{answer !== "" && (
				<div className={styles.head}>
					<span>{answer}</span>
					<Button
						pending={send.pending}
						onClick={() =>
							void send
								.run((ctx) => use.send({ agent, text: answer }, ctx))
								.then((result) => {
									if (result.kind !== "done") return;
									setAnswer("");
									frame.current?.contentWindow?.postMessage({ channel: CHANNEL, kind: "sent" }, "*");
								})
						}
					>
						{t("sendAnswer")}
					</Button>
				</div>
			)}
			{send.error !== undefined && <ErrorLine text={send.error} />}
		</>
	);
}
