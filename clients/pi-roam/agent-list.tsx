import { IconButton } from "@earendil-works/elanor-react";
import {
	ArchiveIcon,
	CalendarMonthIcon,
	ChevronRightIcon,
	UnarchiveIcon,
	useMessages,
	VisibilityIcon,
} from "@earendil-works/pi-roam/v1/web";
import { WorkingMark } from "@earendil-works/pi-roam/v1/web/transcript";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { groupsOf, matching } from "./agent-groups.ts";
import styles from "./agent-list.module.css";
import { type AgentNode, ancestorsOf, canArchive, type Mark, markOf, treeOf } from "./agent-tree.ts";
import type { AgentRow } from "./contract.ts";
import { messages } from "./messages.ts";

type Rows = {
	readonly selected: string | undefined;
	readonly folded: ReadonlySet<string>;
	readonly onFold: (id: string, fold: boolean) => void;
	readonly onOpen: (id: string) => void;
	readonly moving: ReadonlySet<string>;
	readonly onMove: ((agent: AgentRow) => void) | undefined;
	readonly movable: (id: string) => boolean;
};

/** The agents in use by what they need, then the archived ones behind a heading; or what `search` finds in both. */
export function AgentList({
	agents,
	search,
	showArchived,
	onShowArchived,
	...given
}: Omit<Rows, "movable"> & {
	readonly agents: readonly AgentRow[];
	readonly search: string;
	readonly showArchived: boolean;
	readonly onShowArchived: (show: boolean) => void;
}) {
	const { t } = useMessages(messages);
	const inUse = useMemo(() => agents.filter((agent) => agent.archivedAt === undefined), [agents]);
	const archived = useMemo(() => agents.filter((agent) => agent.archivedAt !== undefined), [agents]);
	const movable = useCallback((id: string) => canArchive(agents, id), [agents]);
	const { selected, onFold } = given;
	const known = agents.some((agent) => agent.id === selected);
	const list = useRef<HTMLDivElement>(null);
	// biome-ignore lint/correctness/useExhaustiveDependencies: shows a newly selected agent only, so its parent can still be folded and the archive closed.
	useEffect(() => {
		if (selected === undefined || !known) return;
		if (archived.some((agent) => agent.id === selected)) onShowArchived(true);
		for (const id of ancestorsOf(agents, selected)) onFold(id, false);
		const frame = requestAnimationFrame(() =>
			list.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: "nearest" }),
		);
		return () => cancelAnimationFrame(frame);
	}, [selected, known]);
	const rows = { ...given, movable };
	if (search !== "") {
		const found = matching(agents, search).map((agent) => ({ agent, children: [] }));
		return (
			<div ref={list} className={styles.groups} data-cloud-found={found.length}>
				{found.length === 0 ? <p className={styles.note}>{t("noneFound")}</p> : <Tree nodes={found} {...rows} />}
			</div>
		);
	}
	return (
		<div ref={list} className={styles.groups} data-cloud-agents={inUse.length}>
			{inUse.length === 0 && <p className={styles.note}>{t("noAgents")}</p>}
			{groupsOf(inUse, Date.now()).map((group) => (
				<section key={group.key} data-cloud-group={group.key}>
					<h2 className={styles.heading}>{t(group.key)}</h2>
					<Tree nodes={group.nodes} {...rows} />
				</section>
			))}
			{archived.length > 0 && (
				<section>
					<button
						type="button"
						className={`${styles.heading} ${styles.toggle}`}
						aria-expanded={showArchived}
						data-cloud-archived={archived.length}
						onClick={() => onShowArchived(!showArchived)}
					>
						{t("archivedCount", archived.length)}
						<ChevronRightIcon />
					</button>
					{showArchived && <Tree nodes={treeOf(archived)} {...rows} />}
				</section>
			)}
		</div>
	);
}

function Tree({ nodes, depth = 0, ...rows }: Rows & { readonly nodes: readonly AgentNode[]; readonly depth?: number }) {
	return (
		<ul className={styles.list}>
			{nodes.map((node) => (
				<Branch key={node.agent.id} node={node} depth={depth} {...rows} />
			))}
		</ul>
	);
}

function Branch({ node, depth, ...rows }: Rows & { readonly node: AgentNode; readonly depth: number }) {
	const { selected, folded, onFold, onOpen, moving, onMove, movable } = rows;
	const { agent, children } = node;
	const { t } = useMessages(messages);
	const parent = children.length > 0;
	const shut = parent && folded.has(agent.id);
	const archived = agent.archivedAt !== undefined;
	const move = onMove !== undefined && (archived || movable(agent.id)) ? onMove : undefined;
	return (
		<li>
			<div
				className={styles.row}
				data-selected={agent.id === selected}
				data-movable={move !== undefined}
				data-moving={moving.has(agent.id)}
			>
				<button
					type="button"
					className={styles.open}
					style={{ paddingInlineStart: 10 + depth * 16 }}
					aria-current={agent.id === selected ? "page" : undefined}
					data-cloud-agent={agent.id}
					data-status={agent.status}
					title={agent.task}
					onClick={() => onOpen(agent.id)}
				>
					<span className={styles.name}>{agent.name}</span>
				</button>
				{parent && (
					<button
						type="button"
						className={styles.fold}
						aria-expanded={!shut}
						aria-label={t(shut ? "showChildren" : "hideChildren", agent.name)}
						data-cloud-fold={agent.id}
						onClick={() => onFold(agent.id, !shut)}
					>
						{shut && countBelow(node)}
						<ChevronRightIcon />
					</button>
				)}
				<span className={styles.end}>
					<RowEnd mark={markOf(node, shut)} agent={agent} />
				</span>
				{move !== undefined && (
					<IconButton
						className={styles.move}
						density="compact"
						hierarchy="tertiary"
						disabled={moving.has(agent.id)}
						aria-label={t(archived ? "restoreNamed" : "archiveNamed", agent.name)}
						title={t(archived ? "restore" : "archive")}
						data-cloud-move={agent.id}
						onClick={() => move(agent)}
					>
						{archived ? <UnarchiveIcon /> : <ArchiveIcon />}
					</IconButton>
				)}
			</div>
			{parent && !shut && <Tree nodes={children} depth={depth + 1} {...rows} />}
		</li>
	);
}

function RowEnd({ mark, agent }: { readonly mark: Mark; readonly agent: AgentRow }) {
	const { t } = useMessages(messages);
	switch (mark.kind) {
		case "approval":
			return (
				<span
					className={styles.approval}
					data-cloud-mark="approval"
					role="img"
					aria-label={t("approvals", mark.count)}
				>
					{mark.count}
				</span>
			);
		case "running":
			return (
				<span className={styles.running} data-cloud-mark="running" role="img" aria-label={t("running")}>
					<WorkingMark working />
				</span>
			);
		case "failed":
			return (
				<span className={styles.failed} data-cloud-mark="failed">
					{t("failed")}
				</span>
			);
		case "watching":
		case "scheduled":
			return (
				<span
					className={styles.watching}
					data-cloud-mark={mark.kind}
					role="img"
					aria-label={t(mark.kind)}
					title={t(mark.kind)}
				>
					{mark.kind === "watching" ? <VisibilityIcon /> : <CalendarMonthIcon />}
				</span>
			);
		case "none":
			return age(agent.createdAt);
	}
}

function countBelow(node: AgentNode): number {
	return node.children.reduce((sum, child) => sum + 1 + countBelow(child), 0);
}

export function age(ms: number): string {
	if (ms === 0) return "";
	const minutes = Math.max(0, Math.floor((Date.now() - ms) / 60_000));
	if (minutes < 60) return `${Math.max(1, minutes)}m`;
	return minutes < 1440 ? `${Math.floor(minutes / 60)}h` : `${Math.floor(minutes / 1440)}d`;
}
