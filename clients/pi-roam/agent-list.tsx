import { ArchiveIcon, UnarchiveIcon, useMessages } from "@earendil-works/pi-roam/v1/web";
import { useCallback, useEffect, useMemo, useRef } from "react";
import styles from "./agent-list.module.css";
import { type AgentNode, ancestorsOf, canArchive, type Mark, markOf, treeOf } from "./agent-tree.ts";
import type { AgentRow } from "./contract.ts";
import { messages } from "./messages.ts";

type Rows = {
	readonly selected: string | undefined;
	readonly folded: ReadonlySet<string>;
	readonly detailed: boolean;
	readonly onFold: (id: string, fold: boolean) => void;
	readonly onOpen: (id: string) => void;
	readonly moving: ReadonlySet<string>;
	readonly onMove: ((agent: AgentRow) => void) | undefined;
	readonly movable: (id: string) => boolean;
};

/** The agents in use, then the archived ones behind a heading that opens them. */
export function AgentList({
	agents,
	showArchived,
	onShowArchived,
	...rows
}: Omit<Rows, "movable"> & {
	readonly agents: readonly AgentRow[];
	readonly showArchived: boolean;
	readonly onShowArchived: (show: boolean) => void;
}) {
	const { t } = useMessages(messages);
	const inUse = useMemo(() => agents.filter((agent) => agent.archivedAt === undefined), [agents]);
	const archived = useMemo(() => agents.filter((agent) => agent.archivedAt !== undefined), [agents]);
	const movable = useCallback((id: string) => canArchive(agents, id), [agents]);
	const { selected } = rows;
	const known = agents.some((agent) => agent.id === selected);
	// biome-ignore lint/correctness/useExhaustiveDependencies: opens for a newly selected agent only, not when the open one is archived.
	useEffect(() => {
		if (archived.some((agent) => agent.id === selected)) onShowArchived(true);
	}, [selected, known]);
	return (
		<>
			{inUse.length === 0 && <p className={styles.quiet}>{t("noAgents")}</p>}
			<Tree agents={inUse} movable={movable} {...rows} />
			{archived.length > 0 && (
				<button
					type="button"
					className={styles.archived}
					aria-expanded={showArchived}
					data-cloud-archived={archived.length}
					onClick={() => onShowArchived(!showArchived)}
				>
					<svg className={styles.chevron} viewBox="0 0 16 16" aria-hidden="true">
						<path d="m6 4 4 4-4 4" />
					</svg>
					{t("archivedCount", archived.length)}
				</button>
			)}
			{showArchived && archived.length > 0 && <Tree agents={archived} movable={movable} {...rows} />}
		</>
	);
}

function Tree({ agents, ...rows }: Rows & { readonly agents: readonly AgentRow[] }) {
	const tree = useMemo(() => treeOf(agents), [agents]);
	const { selected, onFold } = rows;
	const list = useRef<HTMLUListElement>(null);
	const known = agents.some((agent) => agent.id === selected);
	// biome-ignore lint/correctness/useExhaustiveDependencies: opens the way to a newly selected agent only, so its parent can still be folded.
	useEffect(() => {
		if (selected === undefined || !known) return;
		for (const id of ancestorsOf(agents, selected)) onFold(id, false);
		const frame = requestAnimationFrame(() =>
			list.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: "nearest" }),
		);
		return () => cancelAnimationFrame(frame);
	}, [selected, known]);
	if (agents.length === 0) return null;
	return (
		<ul ref={list} className={styles.list} data-cloud-agents={agents.length}>
			{tree.map((node) => (
				<Branch key={node.agent.id} node={node} depth={0} {...rows} />
			))}
		</ul>
	);
}

function Branch({ node, depth, ...rows }: Rows & { readonly node: AgentNode; readonly depth: number }) {
	const { selected, folded, detailed, onFold, onOpen, moving, onMove, movable } = rows;
	const { agent, children } = node;
	const { t } = useMessages(messages);
	const parent = children.length > 0;
	const shut = parent && folded.has(agent.id);
	const mark = markOf(node, shut);
	const archived = agent.archivedAt !== undefined;
	const move = !detailed && onMove !== undefined && (archived || movable(agent.id)) ? onMove : undefined;
	return (
		<li>
			<div
				className={styles.row}
				style={{ paddingInlineStart: depth * 16 }}
				data-selected={agent.id === selected}
				data-movable={move !== undefined}
				data-moving={moving.has(agent.id)}
			>
				{parent ? (
					<button
						type="button"
						className={styles.fold}
						aria-expanded={!shut}
						aria-label={t(shut ? "showChildren" : "hideChildren", agent.name)}
						data-cloud-fold={agent.id}
						onClick={() => onFold(agent.id, !shut)}
					>
						<svg viewBox="0 0 16 16" aria-hidden="true">
							<path d="m6 4 4 4-4 4" />
						</svg>
					</button>
				) : (
					<span className={styles.fold} />
				)}
				<button
					type="button"
					className={styles.open}
					aria-current={agent.id === selected ? "page" : undefined}
					data-cloud-agent={agent.id}
					data-status={agent.status}
					title={agent.task}
					onClick={() => onOpen(agent.id)}
				>
					<span className={styles.line}>
						<span className={styles.name}>{agent.name}</span>
						{shut && <span className={styles.quiet}>+{countBelow(node)}</span>}
						<span className={styles.end}>
							<RowEnd mark={mark} agent={agent} />
						</span>
					</span>
					{detailed && (
						<span className={styles.detail}>
							{agent.model}
							{agent.usageCost > 0 ? ` · ${t("cost", agent.usageCost.toFixed(2))}` : ""}
							{agent.status === "stopped" ? ` · ${t("stopped")}` : ""}
						</span>
					)}
				</button>
				{move !== undefined && (
					<button
						type="button"
						className={styles.move}
						disabled={moving.has(agent.id)}
						aria-label={t(archived ? "restoreNamed" : "archiveNamed", agent.name)}
						title={t(archived ? "restore" : "archive")}
						data-cloud-move={agent.id}
						onClick={() => move(agent)}
					>
						{archived ? <UnarchiveIcon /> : <ArchiveIcon />}
					</button>
				)}
			</div>
			{parent && !shut && (
				<ul className={styles.list}>
					{children.map((child) => (
						<Branch key={child.agent.id} node={child} depth={depth + 1} {...rows} />
					))}
				</ul>
			)}
		</li>
	);
}

function RowEnd({ mark, agent }: { readonly mark: Mark; readonly agent: AgentRow }) {
	const { t } = useMessages(messages);
	if (mark.kind === "approval") {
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
	}
	if (mark.kind === "none") return <span className={styles.quiet}>{age(agent.updatedAt)}</span>;
	return (
		<span
			className={styles.dot}
			data-cloud-mark={mark.kind}
			role="img"
			aria-label={t(mark.kind === "running" ? "running" : "failed")}
		/>
	);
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
