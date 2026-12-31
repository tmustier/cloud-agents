import { Button, Heading, Input, Text } from "@earendil-works/elanor-react";
import { CodeText, ErrorLine, useAction, useMessages } from "@earendil-works/pi-roam/v1/web";
import { useEffect, useState } from "react";
import { HEAD, plain, words } from "../shared/letter.ts";
import styles from "./approvals.module.css";
import type { ApprovalRow } from "./contract.ts";
import type { ApprovalsProps } from "./contract.web.ts";
import type { Cloud } from "./in-cloud.tsx";
import { messages } from "./messages.ts";

type Decide = Pick<Cloud["use"], "decide">;

/** Maximum safe delay for 32-bit signed setTimeout (~24.8 days). */
const MAX_TIMEOUT_MS = 2_147_483_647;

export function Approvals({ use, approvals, url }: ApprovalsProps) {
	const { t } = useMessages(messages);
	return (
		<section className={styles.approvals}>
			<Heading level={2} size={6}>
				{t("waiting")}
			</Heading>
			{approvals.map((approval) => (
				<Approval
					key={`${approval.agentId}/${approval.taskId}/${approval.key}`}
					use={use}
					approval={approval}
					url={url}
				/>
			))}
		</section>
	);
}

/** One call that waits for a yes, with what it would do; `use` left out shows it without the buttons. */
export function Approval({
	use,
	approval,
	url,
}: {
	readonly url: string | undefined;
	readonly use: Decide | undefined;
	readonly approval: ApprovalRow;
}) {
	const { t } = useMessages(messages);
	const action = useAction();
	const [reason, setReason] = useState("");
	const why = reason.trim();
	const { until, tool } = approval;
	const email = letterOf(approval);
	const canApprove = email?.missing !== true;
	const title = email?.sending ? t("sendEmail") : tool;
	const [expired, setExpired] = useState(() => Date.now() >= until);
	useEffect(() => {
		let timer: ReturnType<typeof setTimeout> | undefined;
		const schedule = () => {
			const left = until - Date.now();
			if (left <= 0) {
				setExpired(true);
				return;
			}
			setExpired(false);
			timer = setTimeout(schedule, Math.min(left, MAX_TIMEOUT_MS));
		};
		schedule();
		return () => clearTimeout(timer);
	}, [until]);
	const refuse = why === "" ? t("refuse") : t("refuseWithReason");
	const decide = (allow: boolean) => {
		if (use === undefined || Date.now() >= until || (allow && !canApprove)) return;
		void action.run((ctx) =>
			use.decide({ ...callOf(approval), allow, ...(!allow && why !== "" && { reason: why }) }, ctx),
		);
	};
	return (
		<div className={styles.approval} data-cloud-approval={approval.key}>
			<Text>
				<strong>{title}</strong>
			</Text>
			{email ? (
				<div className={styles.letter}>
					{email.fields.map(([label, value]) => (
						<div key={label}>
							<span className={styles.quiet}>{t("field", label)} </span>
							{value}
						</div>
					))}
					{email.body && <div className={styles.body}>{email.body}</div>}
					{email.open && (
						<a href={email.open} target="_blank" rel="noreferrer">
							{t("openDraft")}
						</a>
					)}
					{email.missing && (
						<div>
							{t("missingDraft")}{" "}
							{url && (
								<a href={`${url}/a/${encodeURIComponent(approval.agentId)}`} target="_blank" rel="noreferrer">
									{t("openChat")}
								</a>
							)}
						</div>
					)}
				</div>
			) : (
				<Asked approval={approval} />
			)}
			{use !== undefined && !expired && (
				<Input
					aria-label={`${t("refusalReason")}: ${tool}`}
					autoComplete="off"
					placeholder={t("refusalReason")}
					value={reason}
					disabled={action.pending}
					maxLength={2000}
					onChange={(e) => setReason(e.currentTarget.value)}
				/>
			)}
			<div className={styles.buttons}>
				{use !== undefined && !expired && (
					<>
						{why === "" && canApprove && (
							<Button
								aria-label={`${t("approve")}: ${tool}`}
								pending={action.pending}
								onClick={() => decide(true)}
							>
								{t("approve")}
							</Button>
						)}
						<Button
							hierarchy={why === "" ? "secondary" : "primary"}
							aria-label={`${refuse}: ${tool}`}
							pending={action.pending}
							onClick={() => decide(false)}
						>
							{refuse}
						</Button>
					</>
				)}
				<span className={styles.quiet}>{expired ? t("expired") : t("until", until)}</span>
			</div>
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

/** What a call that waits is, in a few words: an email by its subject or recipients, any other by its tool. */
export function ApprovalLine({ approval }: { readonly approval: Pick<ApprovalRow, "tool" | "arguments"> }) {
	const { t } = useMessages(messages);
	const email = letterOf(approval);
	if (email?.sending !== true) return approval.tool;
	const about = new Map(email.fields);
	return [t("sendEmail"), about.get("Subject") ?? about.get("To")].filter(Boolean).join(" · ");
}

function letterOf({ tool, arguments: json }: Pick<ApprovalRow, "tool" | "arguments">) {
	const args: unknown = JSON.parse(json);
	const entries = typeof args === "object" && args !== null ? Object.entries(args) : [];
	const values = new Map<string, unknown>(entries);
	const sending = /(?:^|__)send_(?:draft|e?mail)$/.test(tool);
	if (!sending && !values.has("draft_id") && !values.has("draftId")) return undefined;
	const fields: Array<[string, string]> = [];
	for (const [key, label] of HEAD) {
		const value = values.get(key);
		const text = value == null ? "" : words(value);
		if (text.trim()) fields.push([label, text]);
		values.delete(key);
	}
	const body = values.get("body");
	const text = typeof body === "string" ? plain(body) : "";
	const open = values.get("open_url");
	const missing = !fields.some(([label]) => label === "To" || label === "Cc" || label === "Bcc") || !text.trim();
	for (const key of ["draft_id", "draftId", "body", "open_url"]) values.delete(key);
	for (const [name, value] of values) fields.push([name, words(value)]);
	return {
		sending,
		fields,
		body: text,
		missing,
		open: typeof open === "string" && /^https:\/\//.test(open) ? open : undefined,
	};
}
