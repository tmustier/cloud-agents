import { Button, Heading, Input, Stack, Text, TextArea } from "@earendil-works/elanor-react";
import {
	ErrorLine,
	type ThingViewProps,
	useAction,
	useMessages,
	useNarrowViewport,
} from "@earendil-works/pi-roam/v1/web";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AgentChat } from "./agent-chat.tsx";
import layout from "./agent-list.module.css";
import { AgentList } from "./agent-list.tsx";
import { ancestorsOf, withLive } from "./agent-tree.ts";
import styles from "./agents-view.module.css";
import { Approvals } from "./approvals.tsx";
import type { AgentRow, ConnectionKind, Screen } from "./contract.ts";
import { messages } from "./messages.ts";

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
	const narrow = useNarrowViewport();
	const { t } = useMessages(messages);
	const [live, setLive] = useState<{ readonly id: string; readonly busy: boolean } | undefined>(undefined);
	const [folded, setFolded] = useState<ReadonlySet<string>>(new Set());
	const onFold = useCallback((id: string, fold: boolean) => {
		setFolded((now) => {
			if (now.has(id) === fold) return now;
			const next = new Set(now);
			if (fold) next.add(id);
			else next.delete(id);
			return next;
		});
	}, []);
	const [showArchived, setShowArchived] = useState(false);
	const [moving, setMoving] = useState<ReadonlySet<string>>(new Set());
	const move = useAction(held);
	const agents = useMemo(() => withLive(held.data.agents, live), [held.data.agents, live]);
	if (!configured) return <Setup held={held} />;
	const screen = route.value;
	const open = (id: string) => route.go({ kind: "agent", id });
	const selected = screen.kind === "agent" ? screen.id : undefined;
	const leaveArchived = (id: string) => {
		const gone = selected === id || (selected !== undefined && ancestorsOf(agents, selected).includes(id));
		if (gone) route.go({ kind: "list" });
	};
	const use = held.can.use;
	const onMove =
		use === undefined
			? undefined
			: async ({ id, archivedAt }: AgentRow) => {
					setMoving((now) => new Set(now).add(id));
					const archive = archivedAt === undefined;
					const result = await move.overlap((ctx) =>
						archive ? use.archive({ agent: id }, ctx) : use.restore({ agent: id }, ctx),
					);
					setMoving((now) => new Set([...now].filter((one) => one !== id)));
					if (archive && result.kind === "done") leaveArchived(id);
				};
	const list = (
		<AgentList
			agents={agents}
			selected={selected}
			showArchived={showArchived}
			onShowArchived={setShowArchived}
			moving={moving}
			onMove={onMove}
			folded={folded}
			detailed={narrow}
			onFold={onFold}
			onOpen={open}
		/>
	);
	const back = narrow ? () => route.go({ kind: "list" }) : undefined;
	const newAgent = <NewAgent held={held} onBack={back} onStarted={(id) => route.replace({ kind: "agent", id })} />;
	const main =
		screen.kind === "agent" ? (
			<AgentChat
				key={screen.id}
				held={held}
				id={screen.id}
				connection={thing}
				workspace={workspace}
				onBack={back}
				panel={screen.panel}
				onPanel={(panel) => route.go({ kind: "agent", id: screen.id, ...(panel === undefined ? {} : { panel }) })}
				onBusy={setLive}
				onArchived={leaveArchived}
			/>
		) : (
			<div className={styles.screen}>
				{narrow && screen.kind === "new" ? (
					newAgent
				) : (
					<Overview held={held} onOpen={open} onNew={narrow ? () => route.go({ kind: "new" }) : undefined}>
						{narrow ? list : newAgent}
					</Overview>
				)}
			</div>
		);
	if (narrow) return main;
	return (
		<div className={layout.split}>
			<nav className={layout.sidebar} aria-label={t("view")} data-cloud-sidebar="">
				<div className={layout.top}>
					<Button density="compact" hierarchy="tertiary" onClick={() => route.go({ kind: "list" })}>
						{t("kindTitle")}
					</Button>
					{held.can.use !== undefined && (
						<Button
							data-cloud-new
							density="compact"
							hierarchy="secondary"
							onClick={() => route.go({ kind: "new" })}
						>
							{t("newShort")}
						</Button>
					)}
				</div>
				<div className={layout.agents}>
					<ErrorLine text={move.error} />
					{list}
				</div>
			</nav>
			<div className={layout.main}>{main}</div>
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

function Overview({
	held,
	onOpen,
	onNew,
	children,
}: {
	readonly held: Held;
	readonly onOpen: (id: string) => void;
	readonly onNew: (() => void) | undefined;
	readonly children: ReactNode;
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
					{held.can.use !== undefined && onNew !== undefined && (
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
			{children}
		</Stack>
	);
}

function NewAgent({
	held,
	onBack,
	onStarted,
}: {
	readonly held: Held;
	readonly onBack: (() => void) | undefined;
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
	if (use === undefined) return null;
	return (
		<Stack gap="medium">
			{onBack !== undefined && (
				<Button hierarchy="tertiary" onClick={onBack}>
					← {t("back")}
				</Button>
			)}
			<Heading level={onBack === undefined ? 2 : 1} size={onBack === undefined ? 5 : 3}>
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
