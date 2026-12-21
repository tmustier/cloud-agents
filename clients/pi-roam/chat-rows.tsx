import { Markdown } from "@earendil-works/elanor-markdown/react";
import { Button, Message } from "@earendil-works/elanor-react";
import type { Context } from "@earendil-works/pi-roam/v1";
import { CodeText, codeLanguage, ErrorLine, useAction, useMessages } from "@earendil-works/pi-roam/v1/web";
import { memo, useLayoutEffect, useRef, useState } from "react";
import styles from "./agent-chat.module.css";
import { type Call, gist, type Row } from "./chat-model.ts";
import { messages } from "./messages.ts";
import type { TimelineEntry } from "./timeline.ts";

type Whole = (entries: readonly number[], ctx: Context) => Promise<TimelineEntry[]>;

export function ChatRow({
	row,
	whole,
	pending = false,
}: {
	readonly row: Row;
	readonly whole: Whole;
	readonly pending?: boolean;
}) {
	const { t } = useMessages(messages);
	switch (row.kind) {
		case "message":
			return (
				<Message.Root align="end" aria-label={row.from ?? t("you")} pending={pending}>
					<Message.Bubble data-cloud-message="">
						{row.from !== undefined && <Message.Sender>{row.from}</Message.Sender>}
						<Message.Text className={styles.said}>{row.text}</Message.Text>
					</Message.Bubble>
				</Message.Root>
			);
		case "answer":
			return <Answer text={row.text} writing={row.writing} />;
		case "thought":
			return (
				<details className={styles.fold}>
					<summary>
						{t("thinking")}
						{row.writing ? "…" : ""}
					</summary>
					<div className={styles.thought}>{row.text}</div>
				</details>
			);
		case "image":
			return <p className={styles.muted}>{t("image")}</p>;
		case "error":
			return <ErrorLine text={row.text} />;
		case "marker":
			return (
				<details className={styles.marker}>
					<summary>{t(row.mark)}</summary>
					<Answer text={row.text} writing={false} />
				</details>
			);
		case "call":
			return <CallRow call={row} whole={whole} />;
	}
}

const Answer = memo(function Answer({ text, writing }: { readonly text: string; readonly writing: boolean }) {
	return (
		<div className={styles.answer} data-cloud-answer="">
			<Markdown breaks text={text} writing={writing} />
		</div>
	);
});

function CallRow({ call, whole }: { readonly call: Call; readonly whole: Whole }) {
	const { t } = useMessages(messages);
	const action = useAction();
	const [full, setFull] = useState<TimelineEntry[] | undefined>(undefined);
	const shown = full === undefined ? call : unclipped(call, full);
	const going = call.status === "running" || call.status === "pending" || call.status === "writing";
	const note =
		call.status === "failed"
			? t("failed")
			: call.status === "parked"
				? t("parked")
				: call.durationMs !== undefined && call.durationMs >= 1000
					? t("seconds", (call.durationMs / 1000).toFixed(1))
					: "";
	const path = shown.arguments.path ?? shown.arguments.file_path;
	const showAll = async () => {
		const result = await action.run((ctx) => whole(call.clippedIn, ctx));
		if (result.kind === "done") setFull(result.value);
	};
	const [open, setOpen] = useState(false);
	const tail = useRef<HTMLPreElement>(null);
	useLayoutEffect(() => {
		if (tail.current !== null) tail.current.scrollTop = tail.current.scrollHeight;
	});
	return (
		<div>
			<details
				className={styles.fold}
				onToggle={(event) => setOpen(event.currentTarget.open)}
				data-cloud-call={call.name}
				data-status={call.status}
			>
				<summary>
					<span className={styles.tool} data-going={going || undefined}>
						{call.name}
					</span>
					<span className={styles.gist}>{gist(call.arguments)}</span>
					{note !== "" && <span className={styles.note}>{note}</span>}
				</summary>
				<div className={styles.call}>
					{Object.entries(shown.arguments).map(([name, value]) =>
						shown.patch !== undefined ? null : (
							<div key={name}>
								<div className={styles.label}>{name}</div>
								<pre className={styles.code}>
									<CodeText
										code={value}
										language={
											name === "command"
												? "bash"
												: name === "content" && path !== undefined
													? codeLanguage(path)
													: undefined
										}
									/>
								</pre>
							</div>
						),
					)}
					{shown.patch !== undefined && (
						<pre className={styles.code} data-cloud-patch="">
							<Patch text={shown.patch} />
						</pre>
					)}
					{shown.output !== "" ? (
						<pre className={styles.code} data-cloud-output="">
							{shown.output}
						</pre>
					) : (
						!going && <span className={styles.muted}>{t("noOutput")}</span>
					)}
					{call.clippedIn.length > 0 && full === undefined && (
						<Button
							density="compact"
							hierarchy="tertiary"
							pending={action.pending}
							onClick={() => void showAll()}
						>
							{t("showAll")}
						</Button>
					)}
					<ErrorLine text={action.error} />
				</div>
			</details>
			{going && !open && call.output !== "" && (
				<pre ref={tail} className={`${styles.code} ${styles.tail}`} data-cloud-tail="">
					{call.output}
				</pre>
			)}
		</div>
	);
}

function Patch({ text }: { readonly text: string }) {
	return text.split("\n").map((line, index) => (
		// biome-ignore lint/suspicious/noArrayIndexKey: a patch's lines have no other identity and never move.
		<span key={index} className={styles.patch} data-change={line.slice(0, 1)}>
			{line}
		</span>
	));
}

function unclipped(call: Call, entries: readonly TimelineEntry[]): Call {
	let shown = call;
	for (const part of entries.flatMap((entry) => entry.parts)) {
		if (part.type === "tool_call" && part.callId === call.callId) shown = { ...shown, arguments: part.arguments };
		if (part.type === "tool_result" && part.callId === call.callId) {
			shown = { ...shown, output: part.text, patch: part.patch };
		}
	}
	return shown;
}
