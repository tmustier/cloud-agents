import { Button, IconButton, SideNavigation, Text } from "@earendil-works/elanor-react";
import { bool, type Context, type EpochMs, idOf, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import {
	ArchiveIcon,
	CloudIcon,
	ConfirmSheet,
	DeleteIcon,
	ErrorLine,
	KeyboardArrowDownIcon,
	plugin,
	useAction,
	useArchived,
	useLinks,
	useMessages,
	useNames,
	usePageSlot,
	useThing,
	useThings,
	useWorkspace,
} from "@earendil-works/pi-roam/v1/web";
import { TimeAgo } from "@earendil-works/pi-roam/v1/web/sessions";
import { type ReactNode, useEffect, useState } from "react";
import { type ConnectionId, ConnectionKind } from "../cloud/contract.ts";
import type { Cloud } from "../cloud/contract.web.ts";
import { archiveOf, type CloudArchived, type LocalArchived } from "./archive-rows.ts";
import styles from "./archive-section.module.css";
import { useFreshList } from "./fresh-list.ts";
import { messages } from "./messages.ts";
import { addStyle } from "./page-style.ts";

const READ = ["agents", "sessions", "error"] as const;
const INFO = ["info"] as const;
/** The rail's own, not a history entry's: it stays as sessions are opened. */
const SCREEN = { screen: "tmustier.cloud.archive" } as const;
const PAGE = 30; // agent-default (not a user rule): 2026-12-24

const Open = plugin("tmustier.cloud").pageSlot("archive-open", {
	initial: false,
	stored: { version: 1, schema: bool() },
});

/** The coding app's Archive, holding the cloud's archived agents too. Pi has no way to add to its own, so this hides it. */
export function ArchiveSection({ root }: { readonly root: WorkspaceId }) {
	const connections = useThings(root, { kind: ConnectionKind });
	const row = connections.kind === "ready" ? connections.rows[0] : undefined;
	const thing = row && idOf(ConnectionKind, row);
	return thing === undefined ? null : <Archive root={root} thing={thing} />;
}

function Archive({ root, thing }: { readonly root: WorkspaceId; readonly thing: ConnectionId }) {
	const { t } = useMessages(messages);
	const [open, setOpen] = usePageSlot(Open, root);
	useEffect(() => addStyle("[data-coding-archive] { display: none; }"), []);
	return (
		<nav data-cloud-archive={open ? "open" : "folded"}>
			<Button
				aria-expanded={open}
				className={`${styles.line} ${styles.fold}`}
				hierarchy="tertiary"
				onClick={() => setOpen(!open)}
			>
				<span className={styles.lead}>
					<ArchiveIcon />
				</span>
				<span>{t("archiveTitle")}</span>
				<span aria-hidden className={styles.chevron}>
					<KeyboardArrowDownIcon />
				</span>
			</Button>
			{open && <Rows root={root} thing={thing} />}
		</nav>
	);
}

function Rows({ root, thing }: { readonly root: WorkspaceId; readonly thing: ConnectionId }) {
	const { t } = useMessages(messages);
	const action = useAction();
	const [most, setMost] = useState(PAGE);
	const local = useArchived(root, SCREEN);
	const hold = useThing(ConnectionKind, root, thing, READ);
	const held = hold.kind === "ready" ? hold.held : undefined;
	useFreshList(held?.can.read, true);
	if (local.kind === "loading" || hold.kind === "loading") return null;
	const rows = archiveOf(local.kind === "ready" ? local.rows : [], held?.data.agents ?? [], held?.data.sessions ?? []);
	const localMore = local.kind === "ready" && local.moreAfter ? local.more : undefined;
	const more = async (ctx: Context) => {
		await localMore?.(ctx);
		setMost(most + PAGE);
	};
	const cloudFailed = held === undefined || held.data.error !== "";
	return (
		<>
			{cloudFailed && <Text className={styles.note}>{t("archiveCloudFailed")}</Text>}
			{local.kind === "failed" && <ErrorLine text={local.error} />}
			{rows.length === 0 && !cloudFailed && <Text className={styles.note}>{t("archiveEmpty")}</Text>}
			<SideNavigation.Root>
				<SideNavigation.List className={styles.rows}>
					{rows
						.slice(0, most)
						.map((row) =>
							row.kind === "cloud" ? (
								<CloudItem key={row.id} row={row} use={held?.can.use} />
							) : (
								<LocalItem key={row.id} row={row} root={root} />
							),
						)}
				</SideNavigation.List>
			</SideNavigation.Root>
			{(rows.length > most || localMore !== undefined) && (
				<Button className={styles.more} hierarchy="tertiary" onClick={() => void action.run(more)}>
					{t("more")}
				</Button>
			)}
			<ErrorLine text={action.error} />
		</>
	);
}

type Restore = (ctx: Context) => Promise<WorkspaceId>;

function Item({
	id,
	at,
	restore,
	children,
	end,
}: {
	readonly id: string;
	readonly at: EpochMs;
	/** Answers what to open. Left out: this person may not. */
	readonly restore: Restore | undefined;
	readonly children: ReactNode;
	readonly end?: ReactNode;
}) {
	const { t } = useMessages(messages);
	const action = useAction();
	const links = useLinks();
	const run = async (ctx: Context) => {
		if (restore !== undefined) links.open({ kind: "workspace", workspace: await restore(ctx) });
	};
	return (
		<SideNavigation.Item data-cloud-archived={id}>
			<div className={styles.line} data-pending={action.pending || undefined}>
				{restore === undefined ? (
					<span className={styles.name}>{children}</span>
				) : (
					<Button
						aria-description={t("restoreAndOpen")}
						className={`${styles.name} ${styles.restore}`}
						hierarchy="tertiary"
						onClick={() => void action.run(run)}
					>
						{children}
					</Button>
				)}
				<span className={styles.end}>
					<TimeAgo at={at} className={styles.time} />
					{end}
				</span>
			</div>
			<ErrorLine text={action.error} />
		</SideNavigation.Item>
	);
}

function CloudItem({ row, use }: { readonly row: CloudArchived; readonly use: Cloud["use"] | undefined }) {
	const { t } = useMessages(messages);
	const restore = use && (async (ctx: Context) => (await use.restore({ agent: row.id }, ctx)).session);
	return (
		<Item id={row.id} at={row.at} restore={restore}>
			<span role="img" aria-label={t("machineTitle")} className={styles.cloud}>
				<CloudIcon />
			</span>
			<span className={styles.text}>{row.name}</span>
		</Item>
	);
}

function LocalItem({ row: { row, at }, root }: { readonly row: LocalArchived; readonly root: WorkspaceId }) {
	const { t } = useMessages(messages);
	const names = useNames();
	const [deleting, setDeleting] = useState(false);
	const place = useWorkspace(row.parent, INFO);
	const held = place.kind === "ready" ? place.held : undefined;
	const move = held?.can.move;
	const info = held?.data.info;
	const { workspace, name } = row;
	const restore =
		move &&
		(async (ctx: Context) => {
			await move.archiveWorkspace({ workspace, archived: false }, ctx);
			return workspace;
		});
	return (
		<Item
			id={workspace}
			at={at}
			restore={restore}
			end={
				move && (
					<IconButton
						aria-label={t("deleteNamed", name)}
						className={styles.delete}
						density="compact"
						hierarchy="tertiary"
						onClick={() => setDeleting(true)}
					>
						<DeleteIcon />
					</IconButton>
				)
			}
		>
			<span className={styles.text}>{name}</span>
			{row.parent !== root && info !== undefined && (
				<span className={styles.place}>{t("archivedIn", names.place(info.kind, info.name))}</span>
			)}
			{deleting && move !== undefined && (
				<ConfirmSheet
					act={t("deleteIt")}
					title={t("deleteTitle", name)}
					text={t("deleteText")}
					onClose={() => setDeleting(false)}
					onConfirm={(ctx) => move.removeWorkspace({ workspace }, ctx)}
				/>
			)}
		</Item>
	);
}
