import { Heading } from "@earendil-works/elanor-react";
import type { Context, WorkspaceId } from "@earendil-works/pi-roam/v1";
import type { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import type { SendPart } from "@earendil-works/pi-roam/v1/sessions";
import { ErrorLine, PiMark, useMessages } from "@earendil-works/pi-roam/v1/web";
import { ModelPicker } from "@earendil-works/pi-roam/v1/web/providers";
import {
	AttachDrop,
	Composer,
	type ComposerHandle,
	type HandOver,
	type SendHow,
	TranscriptColumn,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { useMemo, useRef, useState } from "react";
import type { Held } from "./agents-view.tsx";
import { Approvals } from "./approvals.tsx";
import { useCloudMaker } from "./cloud-session-make.ts";
import type { ConnectionId } from "./contract.ts";
import { messages } from "./messages.ts";
import styles from "./start-screen.module.css";

export function messageText(parts: readonly SendPart[]): string {
	return parts
		.map((part) => (typeof part === "string" ? part : `@${part.label}`))
		.join("")
		.trim();
}

/** What a new agent should do, and the approvals others wait for. The agent is a Pi session from the start. */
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
	const maker = useCloudMaker(workspace);
	const [picked, setPicked] = useState<ModelChoice | null>();
	const model = picked ?? maker.usual;
	const where = useMemo(() => ({ workspace }), [workspace]);
	const composer = useRef<ComposerHandle>(null);
	const footer = (
		<ModelPicker
			addProvidersAt={workspace}
			models={maker.models}
			onChange={setPicked}
			value={model}
			variant="ghost"
		/>
	);
	const send = async (_parts: readonly SendPart[], _how: SendHow, ctx: Context, handOver?: HandOver) => {
		if (maker.make === undefined) throw new Error(maker.problem ?? t("loading"));
		if (model === null) throw new Error(t("noModel"));
		const session = await maker.make(
			{
				name: t("newAgent"),
				nameFromFirstMessage: true,
				model,
				location: (machine) => ({ kind: "scratch", machine }),
			},
			ctx,
		);
		handOver?.(session);
		onStarted(session);
	};
	return (
		<AttachDrop to={composer}>
			<div className={styles.screen}>
				<TranscriptColumn>
					<div className={styles.start} data-cloud-start="">
						<div className={styles.head}>
							<PiMark size={52} />
							<Heading level={1} size={4}>
								{t(use === undefined ? "kindTitle" : "task")}
							</Heading>
						</div>
						<ErrorLine text={maker.problem} />
						{use !== undefined && (
							<Composer
								draft={`cloud/${connection}/new`}
								where={where}
								location={null}
								placeholder={t("taskPlaceholder")}
								footer={footer}
								send={send}
								ref={composer}
							/>
						)}
						{approvals.length > 0 && (
							<Approvals held={held} approvals={approvals} agents={agents} onOpen={onOpen} />
						)}
					</div>
				</TranscriptColumn>
			</div>
		</AttachDrop>
	);
}
