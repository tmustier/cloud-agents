import { Button, Heading, Input, Stack, Text, TextArea } from "@earendil-works/elanor-react";
import { ErrorLine, type ThingViewProps, useAction, useMessages } from "@earendil-works/pi-roam/v1/web";
import { useEffect, useRef, useState } from "react";
import { AgentChat } from "./agent-chat.tsx";
import styles from "./agents-view.module.css";
import { Approvals } from "./approvals.tsx";
import type { ConnectionKind, Screen } from "./contract.ts";
import { messages } from "./messages.ts";
import { Status } from "./status.tsx";

export type Props = ThingViewProps<
	typeof ConnectionKind,
	["url", "hasToken", "error", "agents", "approvals", "refreshedAt"],
	Screen
>;
export type Held = Props["held"];

const LIST_EVERY_MS = 5_000; // agent-default (not a user rule): 2026-12-21

function useEvery(ms: number, key: string, tick: () => void) {
	const latest = useRef(tick);
	latest.current = tick;
	// biome-ignore lint/correctness/useExhaustiveDependencies: `key` restarts it.
	useEffect(() => {
		const run = () => {
			if (document.visibilityState === "visible") latest.current();
		};
		run();
		const timer = setInterval(run, ms);
		document.addEventListener("visibilitychange", run);
		return () => {
			clearInterval(timer);
			document.removeEventListener("visibilitychange", run);
		};
	}, [ms, key]);
}

export function AgentsScreen({ held, route, thing, workspace }: Props) {
	const { url, hasToken } = held.data;
	const configured = url !== "" && hasToken;
	const poll = useAction(held);
	const read = held.can.read;
	useEvery(LIST_EVERY_MS, String(configured), () => {
		if (configured && read !== undefined) void poll.overlap((ctx) => read.refresh(ctx));
	});
	if (!configured) return <Setup held={held} />;
	const screen = route.value;
	if (screen.kind === "agent") {
		return (
			<AgentChat
				key={screen.id}
				held={held}
				id={screen.id}
				connection={thing}
				workspace={workspace}
				onBack={() => route.go({ kind: "list" })}
			/>
		);
	}
	return (
		<div className={styles.screen}>
			{screen.kind === "new" ? (
				<NewAgent
					held={held}
					onBack={() => route.go({ kind: "list" })}
					onStarted={(id) => route.replace({ kind: "agent", id })}
				/>
			) : (
				<AgentList
					held={held}
					onOpen={(id) => route.go({ kind: "agent", id })}
					onNew={() => route.go({ kind: "new" })}
				/>
			)}
		</div>
	);
}

function Setup({ held }: { readonly held: Held }) {
	const { t } = useMessages(messages);
	return (
		<div className={styles.screen}>
			<Stack gap="medium">
				<Heading level={1} size={3}>
					{t("kindTitle")}
				</Heading>
				<Text>{t("notConfigured")}</Text>
				<ConfigureForm held={held} />
				<ErrorLine text={held.data.error === "" ? undefined : held.data.error} />
			</Stack>
		</div>
	);
}

function ConfigureForm({ held }: { readonly held: Held }) {
	const setup = held.can.setup;
	const action = useAction(held);
	const { t } = useMessages(messages);
	const [url, setUrl] = useState(held.data.url);
	const [token, setToken] = useState("");
	if (setup === undefined) return null;
	return (
		<form
			onSubmit={(event) => {
				event.preventDefault();
				if (url !== "" && token !== "") void action.run((ctx) => setup.configure({ url, token }, ctx));
			}}
		>
			<Stack gap="small">
				<Button
					data-cloud-import
					hierarchy="secondary"
					pending={action.pending}
					onClick={() => void action.run((ctx) => setup.importFromCli(ctx))}
				>
					{t("importFromCli")}
				</Button>
				<Input
					aria-label={t("address")}
					placeholder={t("address")}
					value={url}
					onChange={(e) => setUrl(e.currentTarget.value)}
				/>
				<Input
					aria-label={t("token")}
					autoComplete="off"
					placeholder={t("token")}
					type="password"
					value={token}
					onChange={(e) => setToken(e.currentTarget.value)}
				/>
				<Button type="submit" pending={action.pending}>
					{t("save")}
				</Button>
				<ErrorLine text={action.error} />
			</Stack>
		</form>
	);
}

function AgentList({
	held,
	onOpen,
	onNew,
}: {
	readonly held: Held;
	readonly onOpen: (id: string) => void;
	readonly onNew: () => void;
}) {
	const { agents, approvals, error, url } = held.data;
	const { t } = useMessages(messages);
	const action = useAction(held);
	const read = held.can.read;
	const [showSetup, setShowSetup] = useState(false);
	return (
		<Stack gap="medium">
			<div className={styles.header}>
				<Heading level={1} size={3}>
					{t("kindTitle")}
				</Heading>
				<div className={styles.actions}>
					{held.can.use !== undefined && (
						<Button data-cloud-new onClick={onNew}>
							{t("newAgent")}
						</Button>
					)}
					{read !== undefined && (
						<Button
							hierarchy="secondary"
							pending={action.pending}
							onClick={() => void action.run((ctx) => read.refresh(ctx))}
						>
							{t("refresh")}
						</Button>
					)}
					{held.can.setup !== undefined && (
						<Button hierarchy="tertiary" onClick={() => setShowSetup(!showSetup)}>
							{t("connection")}
						</Button>
					)}
				</div>
			</div>
			{showSetup && (
				<Stack gap="small">
					<Text className={styles.muted}>{url}</Text>
					<ConfigureForm held={held} />
				</Stack>
			)}
			<ErrorLine text={action.error ?? (error === "" ? undefined : error)} />
			{approvals.length > 0 && <Approvals held={held} approvals={approvals} agents={agents} onOpen={onOpen} />}
			{agents.length === 0 ? (
				<Text>{t("noAgents")}</Text>
			) : (
				<ul className={styles.list} data-cloud-agents={agents.length}>
					{agents.map((agent) => (
						<li key={agent.id}>
							<button
								type="button"
								className={styles.row}
								data-cloud-agent={agent.id}
								onClick={() => onOpen(agent.id)}
							>
								<span className={styles.rowTop}>
									<strong className={styles.name}>{agent.name}</strong>
									<Status agent={agent} />
								</span>
								<span className={styles.task}>{agent.task}</span>
								<span className={styles.muted}>
									{agent.model} · {ago(agent.updatedAt)}
									{agent.usageCost > 0 ? ` · ${t("cost", agent.usageCost.toFixed(2))}` : ""}
									{agent.pendingApprovals > 0 ? ` · ${t("approvals", agent.pendingApprovals)}` : ""}
								</span>
							</button>
						</li>
					))}
				</ul>
			)}
		</Stack>
	);
}

function NewAgent({
	held,
	onBack,
	onStarted,
}: {
	readonly held: Held;
	readonly onBack: () => void;
	readonly onStarted: (id: string) => void;
}) {
	const { t } = useMessages(messages);
	const action = useAction(held);
	const use = held.can.use;
	const [task, setTask] = useState("");
	const [name, setName] = useState("");
	const [model, setModel] = useState("");
	const models = [...new Set(held.data.agents.map((a) => a.model).filter((m) => m !== ""))].sort();
	const submit = async () => {
		if (use === undefined || task.trim() === "") return;
		const result = await action.run((ctx) =>
			use.start(
				{
					task: task.trim(),
					...(name.trim() ? { name: name.trim() } : {}),
					...(model.trim() ? { model: model.trim() } : {}),
				},
				ctx,
			),
		);
		if (result.kind === "done") onStarted(result.value);
	};
	return (
		<Stack gap="medium">
			<div className={styles.header}>
				<Button hierarchy="tertiary" onClick={onBack}>
					← {t("back")}
				</Button>
			</div>
			<Heading level={1} size={3}>
				{t("newAgent")}
			</Heading>
			<form
				onSubmit={(event) => {
					event.preventDefault();
					void submit();
				}}
			>
				<Stack gap="small">
					<TextArea
						aria-label={t("task")}
						placeholder={t("task")}
						rows={6}
						value={task}
						onChange={(e) => setTask(e.currentTarget.value)}
						onKeyDown={(e) => {
							if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
								e.preventDefault();
								void submit();
							}
						}}
					/>
					<Input
						aria-label={t("name")}
						placeholder={t("name")}
						value={name}
						onChange={(e) => setName(e.currentTarget.value)}
					/>
					<Input
						aria-label={t("model")}
						placeholder={t("model")}
						list="cloud-agent-models"
						value={model}
						onChange={(e) => setModel(e.currentTarget.value)}
					/>
					<datalist id="cloud-agent-models">
						{models.map((m) => (
							<option key={m} value={m} />
						))}
					</datalist>
					<div className={styles.actions}>
						<Button type="submit" data-cloud-start pending={action.pending} disabled={task.trim() === ""}>
							{t("start")}
						</Button>
					</div>
					<ErrorLine text={action.error} />
				</Stack>
			</form>
		</Stack>
	);
}

function ago(ms: number): string {
	if (ms === 0) return "";
	const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
	if (s < 60) return `${s}s ago`;
	if (s < 3600) return `${Math.round(s / 60)}m ago`;
	if (s < 86400) return `${Math.round(s / 3600)}h ago`;
	return `${Math.round(s / 86400)}d ago`;
}
