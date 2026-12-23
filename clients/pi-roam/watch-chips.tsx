import { Chip } from "@earendil-works/elanor-react";
import { ErrorLine, useAction, useMessages, useThing, VisibilityIcon } from "@earendil-works/pi-roam/v1/web";
import type { ComposerButtonProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { ConnectionKind } from "./contract.ts";
import { useFreshList } from "./fresh-list.ts";
import { type Cloud, InCloud } from "./in-cloud.tsx";
import { messages } from "./messages.ts";
import styles from "./watch-chips.module.css";
import { watchLabel } from "./watch-label.ts";

const READ = ["agents"] as const;

/** What wakes a cloud session's agent, under its message box. */
export function WatchesBelow({ where }: ComposerButtonProps) {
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
	const watches = held?.data.agents.find((one) => one.id === agent)?.watches ?? [];
	return <WatchChips agent={agent} watches={watches} use={use} />;
}

export function WatchChips({
	agent,
	watches,
	use,
}: {
	readonly agent: string;
	readonly watches: readonly string[];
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
			{action.error !== undefined && <ErrorLine text={action.error} />}
		</>
	);
}
