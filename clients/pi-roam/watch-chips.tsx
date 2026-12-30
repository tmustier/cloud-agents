import { Chip, Popover } from "@earendil-works/elanor-react";
import type { Context } from "@earendil-works/pi-roam/v1";
import {
	CalendarMonthIcon,
	ErrorLine,
	useAction,
	useMessages,
	useThing,
	VisibilityIcon,
} from "@earendil-works/pi-roam/v1/web";
import type { ComposerButtonProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { useEffect, useState } from "react";
import { Approvals } from "./approvals.tsx";
import { type AgentRow, ConnectionKind } from "./contract.ts";
import { useFreshList } from "./fresh-list.ts";
import { type Cloud, InCloud } from "./in-cloud.tsx";
import { messages } from "./messages.ts";
import { ReplyChips } from "./reply-chips.tsx";
import type { ScheduleRow } from "./shared/schedule-label.ts";
import { isRunnerWatch, watchLabel } from "./shared/watch-label.ts";
import styles from "./watch-chips.module.css";

const READ = ["agents", "approvals", "url"] as const;

/** Under a cloud session's message box: the calls that wait for a yes, likely replies, and what its agent waits for. */
export function WaitsBelow({ where, insert, focus }: ComposerButtonProps) {
	if (where.session === undefined) return null;
	return (
		<InCloud key={where.session} session={where.session} otherwise={() => null}>
			{(cloud) => <OfAgent {...cloud} insert={insert} focus={focus} />}
		</InCloud>
	);
}

function OfAgent({ agent, pi, thing, use, insert, focus }: Cloud & Pick<ComposerButtonProps, "insert" | "focus">) {
	const hold = useThing(ConnectionKind, pi, thing, READ);
	const held = hold.kind === "ready" ? hold.held : undefined;
	useFreshList(held?.can.read, true);
	const row = held?.data.agents.find((one) => one.id === agent);
	useSeen(use, agent, row);
	const approvals = held?.data.approvals.filter((one) => one.agentId === agent) ?? [];
	return (
		<>
			{approvals.length > 0 && <Approvals use={use} approvals={approvals} url={held?.data.url} />}
			<ReplyChips agent={agent} row={row} use={use} insert={insert} focus={focus} />
			<WatchChips agent={agent} watches={row?.watches} schedules={row?.schedules} use={use} />
		</>
	);
}

/**
 * Tells the Worker that its owner has read what the agent said last, once a page they look at shows the session: the
 * Worker then stops calling them to it elsewhere.
 */
export function useSeen(
	use: Pick<Cloud["use"], "seen">,
	agent: string,
	row: Pick<AgentRow, "unread" | "saidThrough"> | undefined,
) {
	const { overlap } = useAction();
	const through = row?.unread === true ? row.saidThrough : undefined;
	useEffect(() => {
		if (through === undefined) return;
		const tell = () => {
			if (document.visibilityState === "visible") void overlap((ctx) => use.seen({ agent, through }, ctx));
		};
		tell();
		document.addEventListener("visibilitychange", tell);
		return () => document.removeEventListener("visibilitychange", tell);
	}, [use, agent, through, overlap]);
}

export function WatchChips({
	agent,
	watches = [],
	schedules = [],
	use,
}: {
	readonly agent: string;
	readonly watches: readonly string[] | undefined;
	readonly schedules: readonly ScheduleRow[] | undefined;
	readonly use: Pick<Cloud["use"], "unwatch" | "unschedule"> | undefined;
}) {
	const { t } = useMessages(messages);

	return (
		<>
			{watches.map((url) => (
				<Ending
					key={`${agent}/watch/${url}`}
					name={watchLabel(url)}
					stop={t("unwatch", watchLabel(url))}
					end={use && ((ctx) => use.unwatch({ agent, url }, ctx))}
				>
					{(remove) => (
						<Chip.Root data-cloud-watch={url}>
							<Chip.Icon>
								<VisibilityIcon />
							</Chip.Icon>
							<Chip.Label>
								{isRunnerWatch(url) ? (
									t("watches", watchLabel(url))
								) : (
									<a href={url} target="_blank" rel="noreferrer" title={url} className={styles.link}>
										{t("watches", watchLabel(url))}
									</a>
								)}
							</Chip.Label>
							{remove}
						</Chip.Root>
					)}
				</Ending>
			))}
			{schedules.map((row) => (
				<Ending
					key={`${agent}/schedule/${row.id}`}
					name={t("schedule", row)}
					stop={t("unschedule", t("schedule", row))}
					end={use && ((ctx) => use.unschedule({ agent, id: row.id }, ctx))}
				>
					{(remove) => (
						<Chip.Root data-cloud-schedule={row.id}>
							<Chip.Icon>
								<CalendarMonthIcon />
							</Chip.Icon>
							<Popover.Root>
								<Chip.Label>
									<Popover.Trigger className={styles.when}>{t("schedule", row)}</Popover.Trigger>
								</Chip.Label>
								<Popover.Portal>
									<Popover.Positioner side="top" sideOffset={8}>
										<Popover.Popup>
											<ScheduleDetail row={row} />
										</Popover.Popup>
									</Popover.Positioner>
								</Popover.Portal>
							</Popover.Root>
							{remove}
						</Chip.Root>
					)}
				</Ending>
			))}
		</>
	);
}

// agent-default (not a user rule): 2026-12-28 — match the page’s time to undo.
const HOLD_MS = 5000;

function Ending({
	name,
	stop,
	end,
	children,
}: {
	readonly name: string;
	readonly stop: string;
	readonly end: ((ctx: Context) => Promise<unknown>) | undefined;
	readonly children: (remove: React.ReactNode) => React.ReactNode;
}) {
	const { t } = useMessages(messages);
	const { run, pending, error } = useAction();
	const [until, setUntil] = useState<number>();
	useEffect(() => {
		if (until === undefined) return;
		if (!end) {
			setUntil(undefined);
			return;
		}
		const timer = setTimeout(() => {
			setUntil(undefined);
			void run(end);
		}, until - Date.now());
		return () => clearTimeout(timer);
	}, [until, run, end]);
	return (
		<>
			{until !== undefined || pending ? (
				<Chip.Root
					render={
						pending ? (
							<span />
						) : (
							<button type="button" aria-label={`${t("undo")}: ${stop}`} onClick={() => setUntil(undefined)} />
						)
					}
				>
					<Chip.Label>{t("stopping", name)}</Chip.Label>
					{!pending && <span className={styles.undo}>{t("undo")}</span>}
				</Chip.Root>
			) : (
				children(
					end && <Chip.Remove aria-label={stop} title={stop} onClick={() => setUntil(Date.now() + HOLD_MS)} />,
				)
			)}
			{error !== undefined && <ErrorLine text={error} />}
		</>
	);
}

function ScheduleDetail({ row }: { readonly row: ScheduleRow }) {
	const { t } = useMessages(messages);
	return (
		<div className={styles.detail}>
			<Popover.Title>{t("schedule", row)}</Popover.Title>
			<p>{row.message}</p>
			{row.script !== undefined && (
				<>
					<p className={styles.quiet}>{t("scheduleScript")}</p>
					<pre className={styles.script}>{row.script}</pre>
				</>
			)}
			<p className={styles.quiet}>
				{t("scheduleNext", row.nextAt)}
				{row.last !== undefined && (
					<>
						<br />
						{t("scheduleLast", row.last.at, row.last.result)}
					</>
				)}
			</p>
		</div>
	);
}
