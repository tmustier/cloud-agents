import { Dropdown, Heading, Input } from "@earendil-works/elanor-react";
import type { Context, WorkspaceId } from "@earendil-works/pi-roam/v1";
import type { SendPart } from "@earendil-works/pi-roam/v1/sessions";
import { PiMark, useMessages } from "@earendil-works/pi-roam/v1/web";
import { Composer, type SendHow, TranscriptColumn } from "@earendil-works/pi-roam/v1/web/transcript";
import { useMemo, useState } from "react";
import type { Held } from "./agents-view.tsx";
import { Approvals } from "./approvals.tsx";
import type { ConnectionId } from "./contract.ts";
import { messages } from "./messages.ts";
import { modelName } from "./model-name.ts";
import styles from "./start-screen.module.css";

const NO_PARTS = [] as const;

export function messageText(parts: readonly SendPart[]): string {
	return parts
		.map((part) => (typeof part === "string" ? part : `@${part.label}`))
		.join("")
		.trim();
}

/** What a new agent should do, and the approvals others wait for. */
export function StartScreen({
	held,
	connection,
	workspace,
	onStarted,
	onOpen,
}: {
	readonly held: Held;
	readonly connection: ConnectionId;
	readonly workspace: WorkspaceId;
	readonly onStarted: (id: string) => void;
	readonly onOpen: (id: string) => void;
}) {
	const { t } = useMessages(messages);
	const use = held.can.use;
	const { agents, approvals } = held.data;
	const [model, setModel] = useState("");
	const where = useMemo(() => ({ workspace }), [workspace]);
	const used = [...new Set(agents.map((agent) => agent.model).filter((id) => id !== ""))].sort().join("\n");
	const footer = useMemo(() => <ModelChoice used={used} value={model} onChange={setModel} />, [used, model]);
	const send = async (parts: readonly SendPart[], _how: SendHow, ctx: Context) => {
		const task = messageText(parts);
		if (use === undefined || task === "") return;
		onStarted(await use.start({ task, ...(model.trim() === "" ? {} : { model: model.trim() }) }, ctx));
	};
	return (
		<div className={styles.screen}>
			<TranscriptColumn>
				<div className={styles.start} data-cloud-start="">
					<div className={styles.head}>
						<PiMark size={52} />
						<Heading level={1} size={4}>
							{t(use === undefined ? "kindTitle" : "task")}
						</Heading>
					</div>
					{use !== undefined && (
						<Composer
							draft={`cloud/${connection}/new`}
							where={where}
							slots={NO_PARTS}
							placeholder={t("taskPlaceholder")}
							footer={footer}
							send={send}
						/>
					)}
					{approvals.length > 0 && <Approvals held={held} approvals={approvals} agents={agents} onOpen={onOpen} />}
				</div>
			</TranscriptColumn>
		</div>
	);
}

const OTHER = "other";

function ModelChoice({
	used,
	value,
	onChange,
}: {
	readonly used: string;
	readonly value: string;
	readonly onChange: (model: string) => void;
}) {
	const { t } = useMessages(messages);
	const [typing, setTyping] = useState(false);
	const items = [
		{ value: "", label: t("defaultModel") },
		...used.split("\n").flatMap((id) => (id === "" ? [] : [{ value: id, label: modelName(id) }])),
		{ value: OTHER, label: t("otherModel") },
	];
	return (
		<div className={styles.model}>
			<Dropdown.Root
				items={items}
				value={typing ? OTHER : value}
				onValueChange={(next) => {
					setTyping(next === OTHER);
					onChange(next === OTHER || next === null ? "" : next);
				}}
			>
				<Dropdown.Trigger aria-label={t("model")} variant="ghost" density="compact" data-cloud-model="">
					<Dropdown.Value />
					<Dropdown.Icon />
				</Dropdown.Trigger>
				<Dropdown.Portal>
					<Dropdown.Positioner>
						<Dropdown.Popup>
							<Dropdown.List>
								{items.map((item) => (
									<Dropdown.Item key={item.value} value={item.value} title={item.value}>
										<Dropdown.ItemText>{item.label}</Dropdown.ItemText>
										<Dropdown.ItemIndicator />
									</Dropdown.Item>
								))}
							</Dropdown.List>
						</Dropdown.Popup>
					</Dropdown.Positioner>
				</Dropdown.Portal>
			</Dropdown.Root>
			{typing && (
				<Input
					autoFocus
					aria-label={t("modelId")}
					placeholder={t("modelId")}
					value={value}
					onChange={(event) => onChange(event.currentTarget.value)}
				/>
			)}
		</div>
	);
}
