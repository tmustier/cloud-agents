import { Button, Heading, IconButton, Text } from "@earendil-works/elanor-react";
import type { Context } from "@earendil-works/pi-roam/v1";
import { CloseIcon, CommandScope, useAction, useMessages } from "@earendil-works/pi-roam/v1/web";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import "@xterm/xterm/css/xterm.css";
import changes from "./changes-pane.module.css";
import { messages } from "./messages.ts";
import styles from "./terminal-pane.module.css";
import { TerminalSession, type TerminalState } from "./terminal-session.ts";

const KEYS = [
	["Esc", "\x1b"],
	["Tab", "\t"],
	["^C", "\x03"],
	["^D", "\x04"],
	["←", "\x1b[D"],
	["↑", "\x1b[A"],
	["↓", "\x1b[B"],
	["→", "\x1b[C"],
] as const;

/** A shell in the agent's sandbox. `address` answers where to attach to it, for one connection. */
export function TerminalPane({
	address,
	onClose,
}: {
	readonly address: (ctx: Context) => Promise<string>;
	readonly onClose: () => void;
}) {
	const { t } = useMessages(messages);
	const place = useRef<HTMLDivElement>(null);
	const session = useRef<TerminalSession | undefined>(undefined);
	const [state, setState] = useState<TerminalState>({ kind: "starting" });
	const { overlap } = useAction();
	const latest = useRef({ address, overlap, t });
	useLayoutEffect(() => {
		latest.current = { address, overlap, t };
	});
	useEffect(() => {
		if (place.current === null) return;
		const started = new TerminalSession(
			place.current,
			async () => {
				const result = await latest.current.overlap((ctx) => latest.current.address(ctx));
				if (result.kind === "done") return result.value;
				throw new Error(latest.current.t("terminalNoAddress"));
			},
			setState,
		);
		session.current = started;
		if (!matchMedia("(pointer: coarse)").matches) started.focus();
		return () => {
			started.stop();
			session.current = undefined;
		};
	}, []);
	const said =
		state.kind === "exited"
			? t("terminalExited", state.code)
			: state.kind === "failed"
				? t("terminalFailed", state.reason)
				: state.kind === "live"
					? undefined
					: t(
							(
								{
									starting: "terminalStarting",
									reconnecting: "terminalReconnecting",
									elsewhere: "terminalElsewhere",
									forbidden: "terminalForbidden",
								} as const
							)[state.kind],
						);
	const again =
		state.kind === "exited"
			? "terminalAgain"
			: state.kind === "elsewhere"
				? "terminalHere"
				: state.kind === "failed"
					? "terminalRetry"
					: undefined;
	return (
		<section className={changes.pane} aria-label={t("terminal")} data-cloud-terminal={state.kind}>
			<header className={changes.header}>
				<Heading level={2} size={6}>
					{t("terminal")}
				</Heading>
				<Text className={changes.muted} role="status">
					{said}
				</Text>
				{again !== undefined && (
					<Button
						density="compact"
						hierarchy="secondary"
						data-cloud-terminal-again=""
						onClick={() => {
							session.current?.connect();
							session.current?.focus();
						}}
					>
						{t(again)}
					</Button>
				)}
				<IconButton
					density="compact"
					hierarchy="tertiary"
					aria-label={t("close")}
					title={t("close")}
					data-cloud-terminal-close=""
					onClick={onClose}
				>
					<CloseIcon />
				</IconButton>
			</header>
			<CommandScope keeps="control-keys">
				<div className={styles.frame} data-dim={state.kind !== "live" || undefined}>
					<div ref={place} className={styles.screen} data-selectable="" />
				</div>
			</CommandScope>
			<div className={styles.keys}>
				{KEYS.map(([label, keys]) => (
					<Button
						key={label}
						density="compact"
						hierarchy="secondary"
						disabled={state.kind !== "live"}
						onClick={() => session.current?.press(keys)}
					>
						{label}
					</Button>
				))}
			</div>
		</section>
	);
}
