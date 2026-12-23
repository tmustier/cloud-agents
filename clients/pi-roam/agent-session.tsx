import { IconButton, Text } from "@earendil-works/elanor-react";
import type { FolderPath, SessionId, WorkspaceId } from "@earendil-works/pi-roam/v1";
import { ArrowBackIcon, ErrorLine, useAction, useMessages } from "@earendil-works/pi-roam/v1/web";
import { SessionFrame } from "@earendil-works/pi-roam/v1/web/coding";
import { type CSSProperties, useEffect, useRef, useState } from "react";
import styles from "./agent-session.module.css";
import type { Held } from "./agents-view.tsx";
import { Approvals } from "./approvals.tsx";
import { folderOfAgent } from "./cloud-paths.ts";
import { choiceFor, useCloudMaker } from "./cloud-session-make.ts";
import type { AgentRow } from "./contract.ts";
import { messages } from "./messages.ts";
import { TitleSpan, useTitleInset } from "./title-span.tsx";

/** An agent as the Pi session it is, made the first time someone opens an agent that was started elsewhere. */
export function AgentSession({
	held,
	id,
	agent,
	made,
	workspace,
	onBack,
	onOpen,
}: {
	readonly held: Held;
	readonly id: string;
	/** Not in the list yet right after its session was made. */
	readonly agent: AgentRow | undefined;
	/** Whether its session was just made here, with the agent's id. */
	readonly made: boolean;
	readonly workspace: WorkspaceId;
	readonly onBack: (() => void) | undefined;
	readonly onOpen: (id: string) => void;
}) {
	const { t } = useMessages(messages);
	const use = held.can.use;
	const maker = useCloudMaker(workspace);
	const action = useAction(held);
	const [session, setSession] = useState(made ? (id as SessionId) : undefined);
	const choice = choiceFor(agent?.model ?? "", maker);
	const make = maker.make;
	const name = agent?.name ?? id;
	const ready = !made && use !== undefined && make !== undefined && choice !== null;
	const asked = useRef(false);
	useEffect(() => {
		if (!ready || asked.current) return;
		asked.current = true;
		void action
			.run(async (ctx) => {
				const known = await use.session({ agent: id }, ctx);
				if (known.session !== null) return known.session;
				return make(
					{
						name: name.slice(0, 200),
						model: choice,
						location: (machine) => ({
							kind: "folder",
							// Pi Roam brands full paths and exports no parser for them.
							location: { machine, folder: folderOfAgent(id) as FolderPath },
						}),
					},
					ctx,
				);
			})
			.then((result) => {
				if (result.kind === "done") setSession(result.value);
			});
	}, [ready, use, make, choice, id, name, action.run]);
	const approvals = held.data.approvals.filter((one) => one.agentId === id);
	return (
		<div className={styles.session} data-cloud-session={session ?? ""}>
			{onBack !== undefined && (
				<TitleSpan className={styles.back}>
					<IconButton density="compact" hierarchy="tertiary" aria-label={t("back")} onClick={onBack}>
						<ArrowBackIcon />
					</IconButton>
				</TitleSpan>
			)}
			<ErrorLine text={action.error ?? maker.problem} />
			{approvals.length > 0 && (
				<Approvals held={held} approvals={approvals} agents={held.data.agents} onOpen={onOpen} />
			)}
			{session === undefined ? (
				action.error === undefined && <Text className={styles.loading}>{t("loading")}</Text>
			) : (
				<Frame session={session} />
			)}
		</div>
	);
}

function Frame({ session }: { readonly session: SessionId }) {
	const element = useRef<HTMLDivElement>(null);
	const { right } = useTitleInset(element);
	const style: CSSProperties & { "--title-inset": string } = { "--title-inset": `${right}px` };
	return (
		<div ref={element} className={styles.frame} style={style}>
			<SessionFrame session={session} />
		</div>
	);
}
