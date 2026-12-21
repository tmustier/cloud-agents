import { Button, Heading, Stack, Text } from "@earendil-works/elanor-react";
import { ErrorLine, useAction, useMessages } from "@earendil-works/pi-roam/v1/web";
import styles from "./agents-view.module.css";
import type { Held } from "./agents-view.tsx";
import type { AgentRow, ApprovalRow } from "./contract.ts";
import { messages } from "./messages.ts";

export function Approvals({
	held,
	approvals,
	agents,
	onOpen,
}: {
	readonly held: Held;
	readonly approvals: readonly ApprovalRow[];
	readonly agents: readonly AgentRow[];
	readonly onOpen?: (id: string) => void;
}) {
	const { t } = useMessages(messages);
	const action = useAction(held);
	const use = held.can.use;
	const names = new Map(agents.map((a) => [a.id, a.name]));
	return (
		<Stack gap="small">
			<Heading level={2} size={5}>
				{t("waiting")}
			</Heading>
			{approvals.map((approval) => (
				<div key={approval.key} className={styles.approval} data-cloud-approval={approval.key}>
					<Text>
						<strong>{approval.tool}</strong>
						{" · "}
						{onOpen ? (
							<button type="button" className={styles.link} onClick={() => onOpen(approval.agentId)}>
								{names.get(approval.agentId) ?? approval.agentId.slice(0, 8)}
							</button>
						) : (
							(names.get(approval.agentId) ?? approval.agentId.slice(0, 8))
						)}
					</Text>
					<pre className={styles.code}>{approval.arguments}</pre>
					{use !== undefined && (
						<div className={styles.actions}>
							<Button
								density="compact"
								pending={action.pending}
								onClick={() => void action.run((ctx) => use.decide({ key: approval.key, allow: true }, ctx))}
							>
								{t("approve")}
							</Button>
							<Button
								density="compact"
								hierarchy="secondary"
								pending={action.pending}
								onClick={() => void action.run((ctx) => use.decide({ key: approval.key, allow: false }, ctx))}
							>
								{t("refuse")}
							</Button>
						</div>
					)}
				</div>
			))}
			<ErrorLine text={action.error} />
		</Stack>
	);
}
