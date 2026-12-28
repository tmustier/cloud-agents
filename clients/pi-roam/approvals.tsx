import { Button, Heading, Input, Text } from "@earendil-works/elanor-react";
import { CodeText, ErrorLine, useAction, useMessages } from "@earendil-works/pi-roam/v1/web";
import { useEffect, useState } from "react";
import styles from "./approvals.module.css";
import type { ApprovalRow } from "./contract.ts";
import type { Cloud } from "./in-cloud.tsx";
import { messages } from "./messages.ts";

type Decide = Pick<Cloud["use"], "decide">;

export function Approvals({
	use,
	approvals,
}: {
	readonly use: Decide | undefined;
	readonly approvals: readonly ApprovalRow[];
}) {
	const { t } = useMessages(messages);
	return (
		<section className={styles.approvals}>
			<Heading level={2} size={6}>
				{t("waiting")}
			</Heading>
			{approvals.map((approval) => (
				<Approval key={`${approval.agentId}/${approval.taskId}/${approval.key}`} use={use} approval={approval} />
			))}
		</section>
	);
}

function Approval({ use, approval }: { readonly use: Decide | undefined; readonly approval: ApprovalRow }) {
	const { t } = useMessages(messages);
	const action = useAction();
	const [reason, setReason] = useState("");
	const why = reason.trim();
	const { until, tool } = approval;
	const [expired, setExpired] = useState(() => Date.now() >= until);
	useEffect(() => {
		const left = until - Date.now();
		setExpired(left <= 0);
		if (left <= 0) return;
		const timer = setTimeout(() => setExpired(true), left);
		return () => clearTimeout(timer);
	}, [until]);
	const refuse = why === "" ? t("refuse") : t("refuseWithReason");
	const decide = (allow: boolean) => {
		if (use === undefined || Date.now() >= until) return;
		void action.run((ctx) =>
			use.decide({ ...callOf(approval), allow, ...(!allow && why !== "" && { reason: why }) }, ctx),
		);
	};
	return (
		<div className={styles.approval} data-cloud-approval={approval.key}>
			<Text>
				<strong>{tool}</strong>
			</Text>
			<Asked approval={approval} />
			<Text className={styles.deadline}>{expired ? t("expired") : t("refusedBy", until)}</Text>
			{use !== undefined && !expired && (
				<>
					<Input
						aria-label={`${t("refusalReason")}: ${tool}`}
						autoComplete="off"
						placeholder={t("refusalReason")}
						value={reason}
						disabled={action.pending}
						maxLength={2000}
						onChange={(e) => setReason(e.currentTarget.value)}
					/>
					<div className={styles.buttons}>
						{why === "" && (
							<Button
								aria-label={`${t("approve")}: ${tool}`}
								pending={action.pending}
								onClick={() => decide(true)}
							>
								{t("approve")}
							</Button>
						)}
						<Button
							hierarchy="secondary"
							aria-label={`${refuse}: ${tool}`}
							pending={action.pending}
							onClick={() => decide(false)}
						>
							{refuse}
						</Button>
					</div>
				</>
			)}
			<ErrorLine text={action.error} />
		</div>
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
