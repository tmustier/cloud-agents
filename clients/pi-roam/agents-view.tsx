import { Button, Heading, IconButton, Input, Stack, Text } from "@earendil-works/elanor-react";
import {
	AddIcon,
	ArrowBackIcon,
	ErrorLine,
	homePath,
	PiMark,
	SearchIcon,
	SettingsIcon,
	type ThingViewProps,
	useAction,
	useLinkHref,
	useMessages,
	useNarrowViewport,
} from "@earendil-works/pi-roam/v1/web";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AgentChat } from "./agent-chat.tsx";
import { AgentList } from "./agent-list.tsx";
import { AgentSession } from "./agent-session.tsx";
import { ancestorsOf, withLive } from "./agent-tree.ts";
import styles from "./agents-view.module.css";
import type { AgentRow, ConnectionKind, Screen } from "./contract.ts";
import { messages } from "./messages.ts";
import { StartScreen } from "./start-screen.tsx";
import { TitleSpan } from "./title-span.tsx";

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
	const href = useLinkHref();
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
	const [search, setSearch] = useState("");
	const [moving, setMoving] = useState<ReadonlySet<string>>(new Set());
	const move = useAction(held);
	const [started, setStarted] = useState<string>();
	const agents = useMemo(() => withLive(held.data.agents, live), [held.data.agents, live]);
	if (!configured) return <Setup held={held} />;
	const screen = route.value;
	const toList = () => route.go({ kind: "list" });
	const selected = screen.kind === "agent" ? screen.id : undefined;
	const leaveArchived = (id: string) => {
		const gone = selected === id || (selected !== undefined && ancestorsOf(agents, selected).includes(id));
		if (gone) toList();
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
	const starting = screen.kind === "new" || (screen.kind === "list" && !narrow);
	const side = (
		<nav className={styles.side} aria-label={t("view")} data-cloud-sidebar="">
			<div className={styles.top}>
				{use !== undefined && (
					<button
						type="button"
						className={styles.action}
						aria-current={starting ? "page" : undefined}
						data-cloud-new=""
						onClick={() => route.go({ kind: "new" })}
					>
						<AddIcon />
						{t("newAgent")}
					</button>
				)}
				<label className={styles.action} data-search="">
					<SearchIcon />
					<input
						type="search"
						aria-label={t("search")}
						placeholder={t("search")}
						value={search}
						data-cloud-search=""
						onChange={(event) => setSearch(event.currentTarget.value)}
						onKeyDown={(event) => {
							if (event.key === "Escape") setSearch("");
						}}
					/>
				</label>
			</div>
			<div className={styles.agents}>
				<ErrorLine text={move.error ?? (held.data.error === "" ? undefined : held.data.error)} />
				<AgentList
					agents={agents}
					search={search.trim()}
					selected={selected}
					showArchived={showArchived}
					onShowArchived={setShowArchived}
					moving={moving}
					onMove={onMove}
					folded={folded}
					onFold={onFold}
					onOpen={(id) => route.go({ kind: "agent", id })}
				/>
			</div>
			<div className={styles.foot}>
				{!narrow && (
					<a className={styles.mark} aria-label={t("home")} href={href(homePath([]))}>
						<PiMark size={20} />
					</a>
				)}
				{held.can.setup !== undefined && (
					<IconButton
						density="compact"
						hierarchy="tertiary"
						aria-label={t("connection")}
						title={t("connection")}
						aria-pressed={screen.kind === "connection"}
						data-cloud-connection=""
						onClick={() => route.go({ kind: "connection" })}
					>
						<SettingsIcon />
					</IconButton>
				)}
			</div>
		</nav>
	);
	if (narrow && screen.kind === "list") return side;
	const onBack = narrow ? toList : undefined;
	const shown = agents.find((one) => one.id === selected);
	const main =
		screen.kind === "agent" && (screen.id === started || (shown !== undefined && isSession(shown))) ? (
			<AgentSession
				key={screen.id}
				held={held}
				id={screen.id}
				agent={shown}
				made={screen.id === started}
				workspace={workspace}
				onBack={onBack}
				onOpen={(id) => route.go({ kind: "agent", id })}
			/>
		) : screen.kind === "agent" ? (
			<AgentChat
				key={screen.id}
				held={held}
				id={screen.id}
				connection={thing}
				workspace={workspace}
				onBack={onBack}
				onOpen={(id) => route.go({ kind: "agent", id })}
				panel={screen.panel}
				onPanel={(panel) => route.go({ kind: "agent", id: screen.id, ...(panel === undefined ? {} : { panel }) })}
				onBusy={setLive}
				onArchived={leaveArchived}
			/>
		) : (
			<>
				{onBack !== undefined && (
					<TitleSpan className={styles.bar}>
						<IconButton density="compact" hierarchy="tertiary" aria-label={t("back")} onClick={onBack}>
							<ArrowBackIcon />
						</IconButton>
					</TitleSpan>
				)}
				{screen.kind === "connection" ? (
					<Setup held={held} />
				) : (
					<StartScreen
						held={held}
						connection={thing}
						workspace={workspace}
						onStarted={(id) => {
							setStarted(id);
							route.replace({ kind: "agent", id });
						}}
						onOpen={(id) => route.go({ kind: "agent", id })}
					/>
				)}
			</>
		);
	if (narrow) return <div className={styles.main}>{main}</div>;
	return (
		<div className={styles.split}>
			{side}
			<div className={styles.main}>{main}</div>
		</div>
	);
}

/** An archived agent is only read, and one on a machine of the person's own has no sandbox for a Pi session. */
const isSession = ({ archivedAt, target }: AgentRow): boolean =>
	archivedAt === undefined && target?.startsWith("runner:") !== true;

function Setup({ held }: { readonly held: Held }) {
	const { t } = useMessages(messages);
	const { url, hasToken, error } = held.data;
	const connected = url !== "" && hasToken;
	return (
		<div className={styles.setup}>
			<Stack gap="medium">
				<Heading level={1} size={4}>
					{t("connection")}
				</Heading>
				<Text className={styles.quiet}>{connected ? t("connectedTo", url) : t("notConfigured")}</Text>
				<ConfigureForm held={held} />
				<ErrorLine text={error === "" ? undefined : error} />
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
			className={styles.form}
			onSubmit={(event) => {
				event.preventDefault();
				if (url !== "" && token !== "") void action.run((ctx) => setup.configure({ url, token }, ctx));
			}}
		>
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
			<div className={styles.buttons}>
				<Button type="submit" pending={action.pending} disabled={url === "" || token === ""}>
					{t("save")}
				</Button>
				<Button
					data-cloud-import
					hierarchy="secondary"
					pending={action.pending}
					onClick={() => void action.run((ctx) => setup.importFromCli(ctx))}
				>
					{t("importFromCli")}
				</Button>
			</div>
			<ErrorLine text={action.error} />
		</form>
	);
}
