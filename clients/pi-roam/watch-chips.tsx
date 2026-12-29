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
import { ConnectionKind } from "./contract.ts";
import { useFreshList } from "./fresh-list.ts";
import { type Cloud, InCloud } from "./in-cloud.tsx";
import { messages } from "./messages.ts";
import type { ScheduleRow } from "./schedule-label.ts";
import styles from "./watch-chips.module.css";
import { isRunnerWatch, watchLabel } from "./watch-label.ts";

const READ = ["agents", "approvals", "url"] as const;

/** What a cloud session's agent waits for, under its message box: approvals, news and schedules. */
export function WaitsBelow({ where }: ComposerButtonProps) {
	if (where.session === undefined) return null;
	return (
		<InCloud key={where.session} session={where.session} otherwise={() => null}>
			{(cloud) => <OfAgent {...cloud} />}
		</InCloud>
	);
}

function OfAgent({ agent, pi, thing, use }: Cloud) {
	const hold = useThing(ConnectionKind, pi, thing, READ);
	const held = hold.kind === "ready" ? hold.held : undefined;
	useFreshList(held?.can.read, true);
	const row = held?.data.agents.find((one) => one.id === agent);
	const approvals = held?.data.approvals.filter((one) => one.agentId === agent) ?? [];
	return (
		<>
			{approvals.length > 0 && <Approvals use={use} approvals={approvals} url={held?.data.url} />}
			<WatchChips agent={agent} watches={row?.watches} schedules={row?.schedules} use={use} />
		</>
	);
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
