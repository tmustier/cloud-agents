import styles from "./agents-view.module.css";
import type { AgentRow } from "./contract.ts";

export function Status({ agent }: { readonly agent: AgentRow }) {
	const tone = agent.status === "running" ? styles.running : agent.status === "failed" ? styles.failed : styles.quiet;
	return (
		<span className={`${styles.pill} ${tone}`} data-cloud-status={agent.status}>
			{agent.activity ? `${agent.status}: ${agent.activity}` : agent.status}
		</span>
	);
}
