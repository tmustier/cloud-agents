import { Button, Heading, IconButton, Text } from "@earendil-works/elanor-react";
import type { Context, WorkspaceId } from "@earendil-works/pi-roam/v1";
import type { SendPart } from "@earendil-works/pi-roam/v1/sessions";
import {
	ArchiveIcon,
	ArrowBackIcon,
	ErrorLine,
	Menu,
	MoreHorizIcon,
	StopCircleIcon,
	TerminalIcon,
	UnarchiveIcon,
	useAction,
	useHeld,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import {
	Composer,
	type SendHow,
	TranscriptColumn,
	TranscriptDock,
	WorkingMark,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import styles from "./agent-chat.module.css";
import { ancestorsOf, canArchive } from "./agent-tree.ts";
import type { Held } from "./agents-view.tsx";
import { Approvals } from "./approvals.tsx";
import { ChangesPane, ChangesToggle, useChanges } from "./changes-pane.tsx";
import { joinKnown, type Known, rowsOf, withoutEnvelope, withPage, withSteps } from "./chat-model.ts";
import { ChatRow } from "./chat-rows.tsx";
import { AgentFeed, type ConnectionId, type Panel } from "./contract.ts";
import { messages } from "./messages.ts";
import { modelName } from "./model-name.ts";
import { messageText } from "./start-screen.tsx";
import { TerminalPane } from "./terminal-pane.tsx";
import type { TimelineEntry } from "./timeline.ts";
import { TitleSpan } from "./title-span.tsx";
import { WatchChips } from "./watch-chips.tsx";

const AT_END = 48; // agent-default (not a user rule): 2026-12-21

const FEED_READ = ["timeline", "problem"] as const;
const NO_PARTS = [] as const;

export function AgentChat({
	held,
	id,
	connection,
	workspace,
	onBack,
	onOpen,
	onBusy,
	onArchived,
	panel,
	onPanel,
}: {
	readonly held: Held;
	readonly id: string;
	readonly connection: ConnectionId;
	readonly workspace: WorkspaceId;
	readonly onBack: (() => void) | undefined;
	readonly onOpen: (id: string) => void;
	readonly onArchived: (id: string) => void;
	readonly panel: Panel | undefined;
	readonly onPanel: (panel: Panel | undefined) => void;
	readonly onBusy: (live: { readonly id: string; readonly busy: boolean } | undefined) => void;
}) {
	const { t } = useMessages(messages);
	const feed = useHeld(AgentFeed, { workspace, connection, agent: id }, FEED_READ);
	const agent = held.data.agents.find((one) => one.id === id);
	const approvals = held.data.approvals.filter((one) => one.agentId === id);
	const use = held.can.use;
	const action = useAction(held);
	const timeline = feed.kind === "ready" ? feed.held.data.timeline : null;
	const problem = feed.kind === "ready" ? feed.held.data.problem : feed.kind === "failed" ? feed.error : "";
	const reads = feed.kind === "ready" ? feed.held : undefined;

	const [known, setKnown] = useState<Known | undefined>(undefined);
	const entries = timeline?.entries;
	const before = timeline?.earlier;
	const fed = useMemo(() => (entries === undefined ? undefined : { entries, earlier: before }), [entries, before]);
	const shown = useMemo(() => (fed === undefined ? known : joinKnown(known, fed)), [known, fed]);
	useEffect(() => {
		if (fed !== undefined) setKnown((now) => joinKnown(now, fed));
	}, [fed]);
	const live = timeline?.live;
	const agents = held.data.agents;
	const names = useMemo(() => new Map(agents.map((one) => [one.id, one.name])), [agents]);
	const rows = useMemo(
		() => (shown === undefined || live === undefined ? [] : withSteps(rowsOf(shown.entries, live, names))),
		[shown, live, names],
	);
	const busy = live?.busy ?? agent?.status === "running";
	const streamed = live?.busy;
	useEffect(() => {
		if (streamed !== undefined) onBusy({ id, busy: streamed });
	}, [id, streamed, onBusy]);
	useEffect(() => () => onBusy(undefined), [onBusy]);

	const scroller = useRef<HTMLDivElement>(null);
	const atEnd = useRef(true);
	useLayoutEffect(() => {
		const element = scroller.current;
		if (element !== null && atEnd.current && timeline !== null) element.scrollTop = element.scrollHeight;
	}, [timeline]);
	useEffect(() => {
		const element = scroller.current;
		if (element === null) return;
		const resized = new ResizeObserver(() => {
			if (atEnd.current) element.scrollTop = element.scrollHeight;
		});
		resized.observe(element);
		return () => resized.disconnect();
	}, []);

	const loadEarlier = async () => {
		const through = shown?.earlier;
		if (reads === undefined || shown === undefined || through === undefined) return;
		const element = scroller.current;
		const fromEnd = element === null ? 0 : element.scrollHeight - element.scrollTop;
		const result = await action.run((ctx) => reads.plain.earlier({ through }, ctx));
		if (result.kind !== "done") return;
		setKnown((now) => (now?.earlier === through ? withPage(now, result.value) : now));
		requestAnimationFrame(() => {
			if (element !== null) element.scrollTop = element.scrollHeight - fromEnd;
		});
	};

	const whole = async (entries: readonly number[], ctx: Context): Promise<TimelineEntry[]> => {
		if (reads === undefined) return [];
		return Promise.all(entries.map((entry) => reads.plain.entry({ id: entry }, ctx)));
	};

	const send = async (parts: readonly SendPart[], how: SendHow, ctx: Context) => {
		if (use === undefined) return;
		const text = messageText(parts);
		if (text === "") return;
		atEnd.current = true;
		await use.send({ agent: id, text, steer: how.whenBusy === "steer" }, ctx);
	};

	const changesOpen = panel === "changes";
	const steps = changesOpen ? (entries ?? []).findLast((entry) => entry.role === "tool")?.id : undefined;
	const changes = useChanges(
		reads === undefined ? undefined : (ctx) => reads.plain.changes({}, ctx),
		`${busy} ${steps ?? ""} ${panel === "terminal"}`,
	);

	const archived = agent?.archivedAt !== undefined;
	const archive = async () => {
		if (use === undefined) return;
		const result = await action.run((ctx) => use.archive({ agent: id }, ctx));
		if (result.kind === "done") onArchived(id);
	};

	const parent = agents.find((one) => one.id === agent?.parentId);
	const working = agents.some(
		(one) =>
			(one.id === id ? busy : one.status === "running") &&
			(one.id === id || ancestorsOf(agents, one.id).includes(id)),
	);
	const archivable = !archived && !busy && canArchive(agents, id);
	const model = agent?.model ?? "";
	const cost = agent?.usageCost ?? 0;
	const footer = useMemo(
		() => (
			<div className={styles.facts}>
				<span title={model}>{modelName(model)}</span>
				{cost > 0 && <span>{t("cost", cost.toFixed(2))}</span>}
			</div>
		),
		[model, cost, t],
	);
	const where = useMemo(() => ({ workspace }), [workspace]);
	const steppedLast = rows.at(-1)?.kind === "steps";
	const special = live?.retry !== undefined || live?.compacting === true;

	return (
		<div className={styles.work} data-panel={panel}>
			<TitleSpan className={styles.header}>
				{onBack !== undefined && (
					<IconButton density="compact" hierarchy="tertiary" aria-label={t("back")} onClick={onBack}>
						<ArrowBackIcon />
					</IconButton>
				)}
				<div className={styles.title}>
					{parent !== undefined && (
						<>
							<button type="button" className={styles.parent} onClick={() => onOpen(parent.id)}>
								{parent.name}
							</button>
							<span className={styles.quiet} aria-hidden="true">
								/
							</span>
						</>
					)}
					<Heading level={1} size={6} title={agent?.name}>
						{agent?.name ?? id}
					</Heading>
					{(archived || (!busy && (agent?.status === "failed" || agent?.status === "stopped"))) && (
						<span className={styles.quiet} data-cloud-status={archived ? "archived" : agent?.status}>
							{t(archived ? "archived" : agent?.status === "failed" ? "failed" : "stopped")}
						</span>
					)}
				</div>
				<ChangesToggle
					changes={changes.changes}
					open={changesOpen}
					onOpen={(open) => onPanel(open ? "changes" : undefined)}
				/>
				{use !== undefined && !archived && (
					<Button
						className={styles.toggle}
						data-cloud-terminal-open=""
						density="compact"
						hierarchy="tertiary"
						iconStart={<TerminalIcon />}
						aria-label={t("terminal")}
						aria-pressed={panel === "terminal"}
						onClick={() => onPanel(panel === "terminal" ? undefined : "terminal")}
					>
						<span className={styles.wide}>{t("terminal")}</span>
					</Button>
				)}
				{use !== undefined && archived && (
					<Button
						data-cloud-restore=""
						density="compact"
						hierarchy="secondary"
						iconStart={<UnarchiveIcon />}
						pending={action.pending}
						onClick={() => void action.run((ctx) => use.restore({ agent: id }, ctx))}
					>
						{t("restore")}
					</Button>
				)}
				{use !== undefined && (archivable || working) && (
					<Menu.Root>
						<Menu.Trigger
							render={
								<IconButton
									density="compact"
									hierarchy="tertiary"
									aria-label={t("more")}
									className={styles.more}
									data-cloud-more=""
								/>
							}
						>
							<MoreHorizIcon />
						</Menu.Trigger>
						<Menu.Portal>
							<Menu.Positioner align="end" sideOffset={4}>
								<Menu.Popup>
									{archivable && (
										<Menu.Item
											closeOnClick
											data-cloud-archive=""
											icon={<ArchiveIcon />}
											onClick={() => void archive()}
										>
											{t("archive")}
										</Menu.Item>
									)}
									{working && (
										<Menu.Item
											closeOnClick
											data-cloud-stop=""
											icon={<StopCircleIcon />}
											onClick={() => void action.run((ctx) => use.stop({ agent: id, tree: true }, ctx))}
										>
											{t("stopTree")}
										</Menu.Item>
									)}
								</Menu.Popup>
							</Menu.Positioner>
						</Menu.Portal>
					</Menu.Root>
				)}
			</TitleSpan>
			<div className={styles.panes}>
				<div className={styles.chat} data-cloud-chat={id}>
					<div
						ref={scroller}
						className={styles.scroller}
						data-follows-end=""
						onScroll={(event) => {
							const element = event.currentTarget;
							atEnd.current = element.scrollHeight - element.scrollTop - element.clientHeight <= AT_END;
						}}
					>
						<TranscriptColumn>
							<div className={styles.rows} data-cloud-transcript={rows.length}>
								{shown?.earlier !== undefined && (
									<Button
										density="compact"
										hierarchy="tertiary"
										pending={action.pending}
										onClick={() => void loadEarlier()}
									>
										{t("earlier")}
									</Button>
								)}
								{timeline === null && problem === "" && <Text className={styles.muted}>{t("loading")}</Text>}
								{timeline !== null && rows.length === 0 && !busy && <Text>{t("noTranscript")}</Text>}
								{rows.map((row) => (
									<ChatRow key={row.key} row={row} whole={whole} going={busy && row === rows.at(-1)} />
								))}
								{live?.queued.map((message) => (
									<ChatRow
										key={`queued-${message.id}`}
										row={{
											kind: "message",
											key: `queued-${message.id}`,
											text: withoutEnvelope(message.text),
											from: t(message.steer ? "steering" : "queued"),
											at: undefined,
											entry: 0,
											files: [],
											images: 0,
										}}
										pending
										whole={whole}
									/>
								))}
								{busy && (special || !steppedLast) && (
									<div className={styles.working} data-cloud-working="">
										<WorkingMark working />
										{live?.retry !== undefined
											? t("retrying", live.retry.error)
											: t(live?.compacting ? "compacting" : "working")}
									</div>
								)}
								{!busy && live?.failure !== undefined && live.failure.reason !== "aborted" && (
									<ErrorLine text={t("runFailed", live.failure.detail ?? live.failure.reason)} />
								)}
								{approvals.length > 0 && (
									<Approvals held={held} approvals={approvals} agents={held.data.agents} />
								)}
							</div>
						</TranscriptColumn>
					</div>
					<TranscriptDock>
						<ErrorLine text={action.error ?? (problem === "" ? undefined : t("reconnecting", problem))} />
						<div className={styles.watches}>
							<WatchChips agent={id} watches={agent?.watches} schedules={agent?.schedules} use={use} />
						</div>
						{use !== undefined && (
							<Composer
								draft={`cloud/${connection}/${id}`}
								where={where}
								slots={NO_PARTS}
								footer={footer}
								placeholder={t("placeholder")}
								send={send}
								stop={busy ? (ctx) => use.abort({ agent: id }, ctx) : undefined}
							/>
						)}
					</TranscriptDock>
				</div>
				{changesOpen && <ChangesPane read={changes} onClose={() => onPanel(undefined)} />}
				{panel === "terminal" && use !== undefined && (
					<TerminalPane
						key={id}
						address={async (ctx) => (await use.terminal({ workspace, agent: id }, ctx)).url}
						onClose={() => onPanel(undefined)}
					/>
				)}
			</div>
		</div>
	);
}
