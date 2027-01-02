import { Markdown } from "@earendil-works/elanor-markdown/react";
import { Button, Message } from "@earendil-works/elanor-react";
import type { Context } from "@earendil-works/pi-roam/v1";
import {
	ChevronRightIcon,
	CodeText,
	codeLanguage,
	ErrorLine,
	SmartToyIcon,
	useAction,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { WorkingMark } from "@earendil-works/pi-roam/v1/web/transcript";
import { memo, useLayoutEffect, useRef, useState } from "react";
import {
	type Call,
	didOf,
	expandedCall,
	gist,
	isGoing,
	type Made,
	type Shown,
	type Step,
	scriptOutput,
	scriptTitle,
} from "../shared/chat-model.ts";
import type { TimelineEntry } from "../shared/timeline.ts";
import { watchLabel } from "../shared/watch-label.ts";
import styles from "./chat-rows.module.css";
import { messages } from "./messages.ts";

type Whole = (entries: readonly number[], ctx: Context) => Promise<TimelineEntry[]>;

export function ChatRow({
	row,
	whole,
	going = false,
	pending = false,
}: {
	readonly row: Exclude<Shown, Made>;
	readonly whole: Whole;
	readonly going?: boolean;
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
						{row.reactions !== undefined && (
							<span role="img" className={styles.reactions} aria-label={t("reacted", row.reactions.join(" "))}>
								{row.reactions.join(" ")}
							</span>
						)}
					</Message.Bubble>
				</Message.Root>
			);
		case "answer":
			return <Answer text={row.text} writing={row.writing} />;
		case "steps":
			return <StepsRow steps={row.steps} going={going} whole={whole} />;
		case "report":
			return (
				<details className={styles.fold} data-cloud-report={row.name}>
					<summary>
						<SmartToyIcon />
						<span className={styles.gist}>{t(row.failed ? "childFailed" : "childDone", row.name)}</span>
						<ChevronRightIcon className={styles.chevron} />
					</summary>
					<div className={styles.inside}>
						<Answer text={row.text} writing={false} />
					</div>
				</details>
			);
		case "event":
			return (
				<p className={styles.muted} data-cloud-event={row.from}>
					{row.url === undefined ? (
						row.from
					) : (
						<a href={row.url} target="_blank" rel="noreferrer">
							{watchLabel(row.url)}
						</a>
					)}
					: {row.title}
					{row.more !== "" && <span className={styles.said}>{`\n${row.more}`}</span>}
				</p>
			);
		case "image":
			return <p className={styles.muted}>{t("image")}</p>;
		case "error":
			return <ErrorLine text={row.times === 1 ? row.text : `${row.text} (${row.times}×)`} />;
		case "marker":
			return (
				<details className={styles.marker}>
					<summary>{t(row.mark)}</summary>
					<Answer text={row.text} writing={false} />
				</details>
			);
	}
}

/** What the agent did before it spoke again, as one line that opens to its steps. */
function StepsRow({
	steps,
	going,
	whole,
}: {
	readonly steps: readonly Step[];
	readonly going: boolean;
	readonly whole: Whole;
}) {
	const { t } = useMessages(messages);
	const [open, setOpen] = useState(false);
	const last = steps.at(-1);
	const only = steps.length === 1 && !going ? last : undefined;
	if (only !== undefined) return <StepRow step={only} whole={whole} />;
	const now = steps.findLast((step) => step.kind === "call" && isGoing(step)) ?? last;
	const did = didOf(steps);
	return (
		<div>
			<details
				className={styles.fold}
				data-cloud-steps={steps.length}
				data-cloud-working={going ? "" : undefined}
				onToggle={(event) => {
					if (event.target === event.currentTarget) setOpen(event.currentTarget.open);
				}}
			>
				<summary>
					{going && <WorkingMark working />}
					<span className={styles.gist}>
						{!going || now === undefined ? (
							t("did", did)
						) : now.kind === "call" ? (
							<CallWords call={now} />
						) : (
							t("thinking")
						)}
					</span>
					{did.failed > 0 && !going && <span className={styles.failed}>{t("failures", did.failed)}</span>}
					<ChevronRightIcon className={styles.chevron} />
				</summary>
				{open && (
					<div className={styles.inside}>
						{steps.map((step) => (
							<StepRow key={step.key} step={step} whole={whole} />
						))}
					</div>
				)}
			</details>
			{!open && now?.kind === "call" && isGoing(now) && <Tail text={now.output} />}
		</div>
	);
}

function StepRow({ step, whole }: { readonly step: Step; readonly whole: Whole }) {
	const { t } = useMessages(messages);
	if (step.kind === "call") return <CallRow key={step.callId} call={step} whole={whole} />;
	return (
		<details className={styles.fold}>
			<summary>
				<span className={styles.gist}>{t(step.writing ? "thinking" : "thought")}</span>
				<ChevronRightIcon className={styles.chevron} />
			</summary>
			<div className={`${styles.inside} ${styles.thought}`}>{step.text}</div>
		</details>
	);
}

const VERBS = {
	bash: ["runningVerb", "ranVerb"],
	read: ["readingVerb", "readVerb"],
	edit: ["editingVerb", "editedVerb"],
	write: ["writingVerb", "wroteVerb"],
} as const;

function CallWords({ call }: { readonly call: Call }) {
	const { t } = useMessages(messages);
	if (call.name === "antigravity") {
		return <span className={styles.tool}>{call.arguments.title || "Antigravity"}</span>;
	}
	if (call.name === "codemode") {
		const count = call.facts?.calls ?? call.calls?.length ?? 0;
		return (
			<>
				<span className={styles.tool}>
					{scriptTitle(call.arguments.code ?? "") ?? t(isGoing(call) ? "runningScript" : "ranScript")}
				</span>{" "}
				{count > 0 && <span className={styles.argument}>{t("calls", count)}</span>}
			</>
		);
	}
	const known = Object.entries(VERBS).find(([name]) => name === call.name)?.[1][isGoing(call) ? 0 : 1];
	return (
		<>
			<span className={styles.tool}>{known === undefined ? call.name : t(known)}</span>{" "}
			<span className={styles.argument}>{gist(call.arguments)}</span>
		</>
	);
}

function Tail({ text }: { readonly text: string }) {
	const tail = useRef<HTMLPreElement>(null);
	useLayoutEffect(() => {
		if (tail.current !== null) tail.current.scrollTop = tail.current.scrollHeight;
	});
	if (text === "") return null;
	return (
		<pre ref={tail} className={`${styles.code} ${styles.tail}`} data-cloud-tail="">
			{text}
		</pre>
	);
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
	const [full, setFull] = useState<TimelineEntry[]>([]);
	const shown = expandedCall(call, full);
	const going = isGoing(call);
	const note =
		call.status === "failed"
			? t("failed")
			: call.status === "stopped"
				? t("stopped")
				: call.status === "declined"
					? t("declined")
					: call.status === "parked"
						? t("parked")
						: call.durationMs !== undefined && call.durationMs >= 1000
							? t("seconds", (call.durationMs / 1000).toFixed(1))
							: "";
	const path = shown.arguments.path ?? shown.arguments.file_path;
	const showAll = async () => {
		if (!shown.clippedIn.length) {
			setFull([]);
			return;
		}
		const result = await action.run((ctx) => whole(shown.clippedIn, ctx));
		if (result.kind === "done") setFull([...full, ...result.value]);
	};
	const [open, setOpen] = useState(false);
	return (
		<div>
			<details
				className={styles.fold}
				onToggle={(event) => setOpen(event.currentTarget.open)}
				data-cloud-call={call.name}
				data-status={call.status}
			>
				<summary>
					<span className={styles.gist}>
						<CallWords call={call} />
					</span>
					{note !== "" && <span className={call.status === "failed" ? styles.failed : styles.note}>{note}</span>}
					<ChevronRightIcon className={styles.chevron} />
				</summary>
				<div className={styles.inside}>
					{shown.calls?.map((one) => (
						<CallRow key={one.key} call={one} whole={whole} />
					))}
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
												: name === "code" && call.name === "codemode"
													? "javascript"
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
					{shown.patch !== undefined && call.status !== "failed" ? null : shown.output !== "" ? (
						<pre className={styles.code} data-cloud-output="">
							{call.name === "codemode" ? scriptOutput(shown.output) : shown.output}
						</pre>
					) : (
						!going && !call.inScript && <span className={styles.muted}>{t("noOutput")}</span>
					)}
					{call.clippedIn.length > 0 && (
						<Button
							density="compact"
							hierarchy="tertiary"
							pending={action.pending}
							onClick={() => void showAll()}
						>
							{shown.clippedIn.length ? t("showAll") : t("showLess")}
						</Button>
					)}
					<ErrorLine text={action.error} />
				</div>
			</details>
			{going && !open && <Tail text={call.output} />}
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
