import { Heading } from "@earendil-works/elanor-react";
import type { Context, FolderPath, SessionId, WorkspaceId } from "@earendil-works/pi-roam/v1";
import type { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import type { SendPart } from "@earendil-works/pi-roam/v1/sessions";
import { ErrorLine, PiMark, useAction, useMessages } from "@earendil-works/pi-roam/v1/web";
import { ModelPicker } from "@earendil-works/pi-roam/v1/web/providers";
import {
	AttachDrop,
	Composer,
	type ComposerHandle,
	type HandOver,
	type SendHow,
	TranscriptColumn,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Held } from "./agents-view.tsx";
import { Approvals } from "./approvals.tsx";
import { folderOfAgent } from "./cloud-paths.ts";
import { useCloudMaker } from "./cloud-session-make.ts";
import type { ConnectionId } from "./contract.ts";
import { messages } from "./messages.ts";
import { RepositoryPicker } from "./repository-picker.tsx";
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
	readonly onStarted: (agent: string, session: SessionId) => void;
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
	const listed = useAction(held);
	const [repositories, setRepositories] = useState<readonly string[]>();
	const [repo, setRepo] = useState<string | null>(null);
	/** Kept for another try when its session could not be made. */
	const waiting = useRef<{ readonly repo: string; readonly agent: string }>(undefined);
	const list = use?.repositories;
	useEffect(() => {
		if (list === undefined) return;
		void listed
			.run((ctx) => list({}, ctx))
			.then((result) => {
				if (result.kind === "done") setRepositories(result.value);
			});
	}, [list, listed.run]);
	const footer = (
		<>
			<RepositoryPicker repositories={repositories} value={repo} onChange={setRepo} />
			<ModelPicker
				addProvidersAt={workspace}
				models={maker.models}
				onChange={setPicked}
				value={model}
				variant="ghost"
			/>
		</>
	);
	const send = async (_parts: readonly SendPart[], _how: SendHow, ctx: Context, handOver?: HandOver) => {
		if (maker.make === undefined) throw new Error(maker.problem ?? t("loading"));
		if (model === null) throw new Error(t("noModel"));
		if (repo !== null && use !== undefined && waiting.current?.repo !== repo) {
			waiting.current = { repo, agent: await use.startIn({ repo }, ctx) };
		}
		const agent = repo === null ? undefined : waiting.current?.agent;
		const session = await maker.make(
			{
				name: t("newAgent"),
				nameFromFirstMessage: true,
				model,
				location: (machine) =>
					agent === undefined
						? { kind: "scratch", machine }
						: // Pi Roam brands full paths and exports no parser for them.
							{ kind: "folder", location: { machine, folder: folderOfAgent(agent) as FolderPath } },
			},
			ctx,
		);
		handOver?.(session);
		waiting.current = undefined;
		onStarted(agent ?? session, session);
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
						<ErrorLine text={maker.problem ?? listed.error} />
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
