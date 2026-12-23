import { Chip, Popover } from "@earendil-works/elanor-react";
import {
	CalendarMonthIcon,
	ErrorLine,
	useAction,
	useMessages,
	useThing,
	VisibilityIcon,
} from "@earendil-works/pi-roam/v1/web";
import type { ComposerButtonProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { Approvals } from "./approvals.tsx";
import { ConnectionKind } from "./contract.ts";
import { useFreshList } from "./fresh-list.ts";
import { type Cloud, InCloud } from "./in-cloud.tsx";
import { messages } from "./messages.ts";
import type { ScheduleRow } from "./schedule-label.ts";
import styles from "./watch-chips.module.css";
import { watchLabel } from "./watch-label.ts";

const READ = ["agents", "approvals"] as const;

/** What a cloud session's agent waits for, under its message box: approvals, news and schedules. */
export function WaitsBelow({ where }: ComposerButtonProps) {
	if (where.session === undefined) return null;
	return (
		<InCloud session={where.session} otherwise={() => null}>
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
			{approvals.length > 0 && <Approvals use={use} approvals={approvals} />}
			<WatchChips agent={agent} watches={row?.watches} schedules={row?.schedules} use={use} />
		</>
	);
}

function WatchChips({
	agent,
	watches = [],
	schedules = [],
	use,
}: {
	readonly agent: string;
	readonly watches: readonly string[] | undefined;
	readonly schedules: readonly ScheduleRow[] | undefined;
	readonly use: Cloud["use"] | undefined;
}) {
	const { t } = useMessages(messages);
	const action = useAction();
	return (
		<>
			{watches.map((url) => (
				<Chip.Root key={url} data-cloud-watch={url}>
					<Chip.Icon>
						<VisibilityIcon />
					</Chip.Icon>
					<Chip.Label>
						<a href={url} target="_blank" rel="noreferrer" title={url} className={styles.link}>
							{t("watches", watchLabel(url))}
						</a>
					</Chip.Label>
					{use !== undefined && (
						<Chip.Remove
							aria-label={t("unwatch", watchLabel(url))}
							title={t("unwatch", watchLabel(url))}
							disabled={action.pending}
							onClick={() => void action.run((ctx) => use.unwatch({ agent, url }, ctx))}
						/>
					)}
				</Chip.Root>
			))}
			{schedules.map((row) => (
				<Chip.Root key={row.id} data-cloud-schedule={row.id}>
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
					{use !== undefined && (
						<Chip.Remove
							aria-label={t("unschedule", t("schedule", row))}
							title={t("unschedule", t("schedule", row))}
							disabled={action.pending}
							onClick={() => void action.run((ctx) => use.unschedule({ agent, id: row.id }, ctx))}
						/>
					)}
				</Chip.Root>
			))}
			{action.error !== undefined && <ErrorLine text={action.error} />}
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
