import {
	type FacetSelf,
	formatBytes,
	type JsonObject,
	type JsonValue,
	type RequestId,
} from "@earendil-works/pi-roam/v1";
import { useLinks, useMessages, useRequest } from "@earendil-works/pi-roam/v1/web";
import { type CardCall, type ToolCall, toolCard } from "@earendil-works/pi-roam/v1/web/transcript";
import { useEffect, useState } from "react";
import { OfSession, type SessionAgent, useWaiting } from "../cloud/contract.web.ts";
import { SETTLED_ELSEWHERE } from "../cloud/requests.ts";
import { moveOf } from "../shared/whose-move.ts";
import { messages } from "./messages.ts";
import { sentFiles, showsAs } from "./sent-file.ts";
import { SentView } from "./sent-view.tsx";
import styles from "./tool-cards.module.css";

const argsOf = (call: CardCall): JsonObject => (call.args.kind === "object" ? call.args.value : {});
const text = (value: JsonValue | undefined): string => (typeof value === "string" ? value.trim() : "");
const list = (value: JsonValue | undefined): readonly JsonValue[] => (Array.isArray(value) ? value : []);
const object = (value: JsonValue | undefined): JsonObject =>
	typeof value === "object" && value !== null && !Array.isArray(value) ? value : {};
const count = (value: JsonValue | undefined): number => (typeof value === "number" && value > 0 ? value : 0);
const baseName = (path: string) => path.split("/").at(-1) ?? "";

/**
 * How Pi's transcript shows the tools a cloud agent talks to its owner with: what it asks, its plan, the files it
 * sends, the agents it starts, what it schedules and what its conversation is about.
 */
export function cloudToolCards(self: FacetSelf): void {
	toolCard(self, "ask_owner", {
		describe: (call) => {
			const first = text(object(list(argsOf(call).questions)[0]).question);
			return first === ""
				? { kind: "tool", verb: messages.message("cardAskedNothing") }
				: { kind: "tool", verb: messages.message("cardAsked"), object: first };
		},
		summary: (times, place) => ({ message: messages.message("cardAskedTimes", times, place), count: times }),
		hasResult: (call) => call.status !== "error" && list(argsOf(call).questions).length > 0,
		result: Questions,
	});
	toolCard(self, "plan", {
		describe: (call) => ({
			kind: "tool",
			verb: messages.message("cardPlan", count(argsOf(call).done), list(argsOf(call).steps).length),
		}),
		summary: (times, place) => ({ message: messages.message("cardPlanTimes", times, place), count: times }),
		hasResult: (call) => list(argsOf(call).steps).length > 0,
		result: Plan,
	});
	toolCard(self, "where_it_stands", {
		describe: (call) => ({
			kind: "tool",
			verb: messages.message("cardTopics", list(argsOf(call).topics).length),
		}),
		summary: (times, place) => ({ message: messages.message("cardTopicsTimes", times, place), count: times }),
		hasResult: (call) => list(argsOf(call).topics).length > 0,
		result: Topics,
	});
	toolCard(self, "send_file", {
		describe: (call) => {
			const name = text(argsOf(call).name) || baseName(text(argsOf(call).path));
			return { kind: "file", verb: messages.message("cardSent"), object: name };
		},
		summary: (times, place) => ({ message: messages.message("cardSentTimes", times, place), count: times }),
		hasResult: (call) => call.status === "done",
		result: Sent,
	});
	toolCard(self, "agent_start", {
		describe: (call) => ({
			kind: "agent",
			verb: messages.message("cardStarted"),
			object: text(argsOf(call).name) || text(argsOf(call).task).slice(0, 80),
		}),
		summary: (times, place) => ({ message: messages.message("cardStartedTimes", times, place), count: times }),
		hasResult: (call) => call.status === "done",
		result: Started,
	});
	toolCard(self, "schedule", {
		describe: (call) => {
			const args = argsOf(call);
			const action = text(args.action);
			const name = text(args.name) || text(args.message).slice(0, 80);
			if (action === "stop") return { kind: "tool", verb: messages.message("cardUnscheduled") };
			if (action === "list") return { kind: "tool", verb: messages.message("cardSchedules") };
			return { kind: "tool", verb: messages.message("cardScheduled"), object: name };
		},
		summary: (times, place) => ({ message: messages.message("cardScheduledTimes", times, place), count: times }),
		hasResult: (call) => text(argsOf(call).action) === "add" && call.status === "done",
		result: Scheduled,
	});
	toolCard(self, "alert_owner", {
		describe: () => ({ kind: "tool", verb: messages.message("cardAlerted") }),
		summary: (times, place) => ({ message: messages.message("cardAlertedTimes", times, place), count: times }),
		hasResult: (call) => text(argsOf(call).message) !== "",
		result: Alerted,
	});
}

type Question = {
	readonly question: string;
	readonly why: string;
	readonly picks: readonly string[];
	readonly options: readonly { readonly label: string; readonly about: string }[];
};

const questionsOf = (call: CardCall): Question[] =>
	list(argsOf(call).questions).flatMap((value) => {
		const one = object(value);
		const question = text(one.question);
		if (question === "") return [];
		const options = list(one.options).map((option) => {
			const { label, about, against, effect } = object(option);
			const cost = text(against);
			return {
				label: text(label),
				about: [text(about), cost === "" ? "" : `− ${cost}`, text(effect)].filter(Boolean).join(" "),
			};
		});
		return [
			{
				question,
				why: text(one.why),
				picks: one.multiple === true ? list(one.picks).map(text) : [text(one.pick)],
				options,
			},
		];
	});

function Questions({ call }: { readonly call: ToolCall }) {
	const questions = questionsOf(call);
	const closed = () => questions.map((one) => <Asked key={one.question} asked={one} />);
	return (
		<OfSession session={call.session} otherwise={closed}>
			{(of) => questions.map((one) => <AskedOf key={one.question} asked={one} of={of} />)}
		</OfSession>
	);
}

/** A question as its agent put it, to read: answering is the request's. */
function Asked({ asked, note }: { readonly asked: Question; readonly note?: React.ReactNode }) {
	const { t } = useMessages(messages);
	return (
		<section className={styles.card}>
			<span className={styles.title}>{asked.question}</span>
			{asked.why !== "" && <span className={styles.quiet}>{asked.why}</span>}
			{asked.options.length > 0 && (
				<ul className={styles.list}>
					{asked.options.map((option) => (
						<li key={option.label} className={styles.row}>
							<span className={styles.sign}>·</span>
							<span>
								{option.label}
								{asked.picks.includes(option.label) && (
									<span className={styles.quiet}> · {t("agentPick")}</span>
								)}
								{option.about !== "" && <span className={styles.quiet}> — {option.about}</span>}
							</span>
						</li>
					))}
				</ul>
			)}
			{note}
		</section>
	);
}

function AskedOf({ asked, of }: { readonly asked: Question; readonly of: SessionAgent }) {
	const { t } = useMessages(messages);
	const open = (of.row?.asks ?? []).find((ask) => ask.question === asked.question);
	const waiting = useWaiting(open !== undefined && open.form === undefined);
	const found = waiting.find((one) => one.kind === "question" && one.agent === of.agent && one.id === open?.id);
	const [request, setRequest] = useState<RequestId>();
	useEffect(() => {
		if (found !== undefined) setRequest(found.request);
	}, [found]);
	if (request !== undefined) return <Answering asked={asked} request={request} />;
	const page = of.lists.url === "" ? undefined : `${of.lists.url}/a/${encodeURIComponent(of.agent)}`;
	return (
		<Asked
			asked={asked}
			note={
				open?.form !== undefined && (
					<span className={styles.quiet}>
						{t("answerOnPage")}{" "}
						{page !== undefined && (
							<a href={page} target="_blank" rel="noreferrer">
								{t("openPage")}
							</a>
						)}
					</span>
				)
			}
		/>
	);
}

function Answering({ asked, request }: { readonly asked: Question; readonly request: RequestId }) {
	const { t } = useMessages(messages);
	const state = useRequest(request);
	const view = state.shown?.available === true ? state.shown : undefined;
	if (view === undefined) return <Asked asked={asked} />;
	const outcome = view.outcome ?? undefined;
	if (outcome === undefined) {
		return (
			<section className={styles.card}>
				<span className={styles.title}>{asked.question}</span>
				{asked.why !== "" && <span className={styles.quiet}>{asked.why}</span>}
				{state.renderForm()}
			</section>
		);
	}
	const said = outcome.kind === "resolved" ? text(object(outcome.answers?.[0]?.answer).text) : "";
	const isSkipped = outcome.kind === "declined" && outcome.why !== SETTLED_ELSEWHERE;
	const how = said !== "" ? t("askAnswered", said) : isSkipped ? t("askSkipped") : t("askClosed");
	return <Asked asked={asked} note={<span className={styles.quiet}>{how}</span>} />;
}

function Plan({ call }: { readonly call: ToolCall }) {
	const steps = list(argsOf(call).steps).map(text);
	const done = count(argsOf(call).done);
	return (
		<section className={styles.card}>
			<ol className={styles.list}>
				{steps.map((step, index) => (
					// biome-ignore lint/suspicious/noArrayIndexKey: a call's steps never change.
					<li key={index} className={styles.row}>
						<span className={styles.sign}>{index < done ? "✓" : index === done ? "→" : "·"}</span>
						<span className={index < done ? styles.done : index === done ? styles.now : undefined}>{step}</span>
					</li>
				))}
			</ol>
		</section>
	);
}

const TOPIC_SIGN = { yours: "●", open: "○", later: "◷", done: "✓" } as const;
const isTopicState = (value: string): value is keyof typeof TOPIC_SIGN => value in TOPIC_SIGN;

function Topics({ call }: { readonly call: ToolCall }) {
	const { t } = useMessages(messages);
	return (
		<section className={styles.card}>
			<ul className={styles.list}>
				{list(argsOf(call).topics).map((value, index) => {
					const { title, state, note } = object(value);
					const at = text(state);
					const known = isTopicState(at) ? at : "open";
					return (
						// biome-ignore lint/suspicious/noArrayIndexKey: a call's topics never change.
						<li key={index} className={styles.row}>
							<span className={styles.sign} title={t("topicState", known)}>
								{TOPIC_SIGN[known]}
							</span>
							<span className={known === "done" ? styles.done : known === "yours" ? styles.now : undefined}>
								{text(title)}
								{text(note) !== "" && <span className={styles.quiet}> — {text(note)}</span>}
							</span>
						</li>
					);
				})}
			</ul>
		</section>
	);
}

function Sent({ call }: { readonly call: ToolCall }) {
	const { t } = useMessages(messages);
	const args = argsOf(call);
	const [file, before] = sentFiles(call.output);
	const name = file?.name ?? (text(args.name) || baseName(text(args.path)));
	const note = text(args.note);
	const shows = file !== undefined && showsAs(file) !== "name";
	return (
		<section className={shows ? `${styles.card} ${styles.wide}` : styles.card}>
			<span className={styles.head}>
				<span className={styles.title}>{name}</span>
				{file !== undefined && <span className={styles.quiet}>{formatBytes(file.size)}</span>}
			</span>
			{note !== "" && <span>{note}</span>}
			{file !== undefined && (
				<OfSession session={call.session}>
					{(of) =>
						before === undefined ? (
							<SentView of={of} file={file} />
						) : (
							<div className={styles.pair}>
								<figure>
									<figcaption className={styles.quiet}>{t("sentBefore")}</figcaption>
									<SentView of={of} file={before} />
								</figure>
								<figure>
									<figcaption className={styles.quiet}>{t("sentAfter")}</figcaption>
									<SentView of={of} file={file} />
								</figure>
							</div>
						)
					}
				</OfSession>
			)}
		</section>
	);
}

// The Worker's `agent_start` names the agent it made first in its answer (src/agent.ts).
const STARTED = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/;

function Started({ call }: { readonly call: ToolCall }) {
	const { t } = useMessages(messages);
	const links = useLinks();
	const args = argsOf(call);
	const child = STARTED.exec(call.output)?.[0];
	const name = text(args.name);
	return (
		<section className={styles.card}>
			<span className={styles.head}>
				<span className={styles.title}>{name || t("startedAgent")}</span>
				{text(args.model) !== "" && <span className={styles.quiet}>{text(args.model)}</span>}
			</span>
			<span className={styles.quiet}>{text(args.task)}</span>
			{child !== undefined && (
				<OfSession session={call.session}>
					{(of) => {
						const row = of.lists.agents.find((one) => one.id === child);
						const shown = (of.lists.sessions ?? []).find((one) => one.agent === child)?.session;
						return (
							<span className={styles.head}>
								{row !== undefined && (
									<span className={styles.quiet}>{t("agentState", moveOf(row).state)}</span>
								)}
								{shown !== undefined && (
									<button
										type="button"
										className={styles.link}
										onClick={() => links.open({ kind: "workspace", workspace: shown })}
									>
										{t("openStarted")}
									</button>
								)}
							</span>
						);
					}}
				</OfSession>
			)}
		</section>
	);
}

function Scheduled({ call }: { readonly call: ToolCall }) {
	const { t } = useMessages(messages);
	const args = argsOf(call);
	const name = text(args.name);
	const said = text(args.message);
	return (
		<section className={styles.card}>
			<span className={styles.head}>
				<span className={styles.title}>{name || said}</span>
				<OfSession session={call.session}>
					{(of) => {
						const kept = (of.row?.schedules ?? []).find((one) => one.message.trim() === said);
						return kept === undefined ? null : <span className={styles.quiet}>{t("schedule", kept)}</span>;
					}}
				</OfSession>
			</span>
			{name !== "" && said !== "" && <span className={styles.quiet}>{said}</span>}
		</section>
	);
}

function Alerted({ call }: { readonly call: ToolCall }) {
	return (
		<section className={styles.card}>
			<span>{text(argsOf(call).message)}</span>
		</section>
	);
}
