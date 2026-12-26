import { Button, Heading, Text } from "@earendil-works/elanor-react";
import { CodeText, ErrorLine, useAction, useMessages } from "@earendil-works/pi-roam/v1/web";
import styles from "./approvals.module.css";
import type { ApprovalRow } from "./contract.ts";
import type { Cloud } from "./in-cloud.tsx";
import { messages } from "./messages.ts";

export function Approvals({
	use,
	approvals,
}: {
	readonly use: Cloud["use"] | undefined;
	readonly approvals: readonly ApprovalRow[];
}) {
	const { t } = useMessages(messages);
	const action = useAction();
	return (
		<section className={styles.approvals}>
			<Heading level={2} size={6}>
				{t("waiting")}
			</Heading>
			{approvals.map((approval) => (
				<div
					key={`${approval.agentId}/${approval.taskId}/${approval.key}`}
					className={styles.approval}
					data-cloud-approval={approval.key}
				>
					<Text>
						<strong>{approval.tool}</strong>
					</Text>
					<Asked approval={approval} />
					{use !== undefined && (
						<div className={styles.buttons}>
							<Button
								pending={action.pending}
								onClick={() => void action.run((ctx) => use.decide({ ...callOf(approval), allow: true }, ctx))}
							>
								{t("approve")}
							</Button>
							<Button
								hierarchy="secondary"
								pending={action.pending}
								onClick={() => void action.run((ctx) => use.decide({ ...callOf(approval), allow: false }, ctx))}
							>
								{t("refuse")}
							</Button>
						</div>
					)}
				</div>
			))}
			<ErrorLine text={action.error} />
		</section>
	);
}

const callOf = ({ key, agentId, taskId }: ApprovalRow) => ({ key, agentId, taskId });

/** What a tool would be given: a lone argument, such as a command, as it is; several by their names. */
function Asked({ approval }: { readonly approval: ApprovalRow }) {
	const given = argumentsOf(approval.arguments);
	const only = given.length === 1 ? given[0]?.[1] : undefined;
	return (
		<pre className={styles.code}>
			{only !== undefined ? (
				<CodeText code={only} language={approval.tool === "bash" ? "bash" : undefined} />
			) : (
				given.map(([name, value]) => `${name}: ${value}`).join("\n")
			)}
		</pre>
	);
}

function argumentsOf(json: string): (readonly [string, string])[] {
	const given: unknown = JSON.parse(json);
	return typeof given === "object" && given !== null
		? Object.entries(given).map(
				([name, value]) => [name, typeof value === "string" ? value : JSON.stringify(value, null, 2)] as const,
			)
		: [["", json]];
}
