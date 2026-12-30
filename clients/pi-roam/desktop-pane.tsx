import { Button, Text } from "@earendil-works/elanor-react";
import type { SessionId } from "@earendil-works/pi-roam/v1";
import { ComputerIcon, useAction, useMessages } from "@earendil-works/pi-roam/v1/web";
import { TitleBarItem } from "@earendil-works/pi-roam/v1/web/chrome";
import {
	type SessionPartProps,
	type SideCommandsProps,
	type SidePartProps,
	useSessionSide,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { DesktopPane } from "./contract.web.ts";
import styles from "./desktop-pane.module.css";
import { InCloud } from "./in-cloud.tsx";
import { messages } from "./messages.ts";
import { type DesktopChannel, DesktopSession, type DesktopState } from "./shared/desktop-session.ts";

function DesktopButton({ session, onOpen }: { readonly session: SessionId; readonly onOpen: () => void }) {
	const { t } = useMessages(messages);
	return (
		<InCloud session={session} otherwise={() => null}>
			{() => (
				<Button
					density="compact"
					hierarchy="tertiary"
					iconStart={<ComputerIcon />}
					data-cloud-desktop-open=""
					onClick={onOpen}
				>
					{t("desktop")}
				</Button>
			)}
		</InCloud>
	);
}

/** Offers the desktop in the window's bar while a cloud session shows. */
export function DesktopInBar({ session, open }: SideCommandsProps<undefined>) {
	return (
		<TitleBarItem>
			<DesktopButton session={session} onOpen={() => open()} />
		</TitleBarItem>
	);
}

/** The same in the session's own header, which it has in Agents, where the window's bar takes nothing from it. */
export function DesktopInHeader({ session }: SessionPartProps) {
	const side = useSessionSide();
	return side === undefined ? null : <DesktopButton session={session} onOpen={() => side.open(DesktopPane)} />;
}

export function DesktopView({ session }: SidePartProps<undefined>) {
	const { overlap } = useAction();
	const { t } = useMessages(messages);
	return (
		<InCloud
			session={session}
			otherwise={(why) => <Text className={styles.note}>{t(why === "local" ? "desktopLocal" : "loading")}</Text>}
		>
			{({ agent, pi, use }) => (
				<Desktop
					key={agent}
					connect={async (channel, wake, signal) => {
						const result = await overlap((ctx) => use.desktop({ workspace: pi, agent, channel, wake }, ctx));
						signal.throwIfAborted();
						if (result.kind === "failed") throw new Error(result.error);
						if (result.kind !== "done") throw new Error(t("terminalNoAddress"));
						const url = new URL(result.value.url, location.href);
						url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
						return new WebSocket(url);
					}}
				/>
			)}
		</InCloud>
	);
}

function Desktop({
	connect,
}: {
	readonly connect: (channel: DesktopChannel, wake: boolean, signal: AbortSignal) => Promise<WebSocket>;
}) {
	const { t } = useMessages(messages);
	const canvas = useRef<HTMLCanvasElement>(null);
	const session = useRef<DesktopSession | undefined>(undefined);
	const [state, setState] = useState<DesktopState>({ kind: "starting" });
	const latest = useRef(connect);
	const pasteHint = t("pasteHint");
	useLayoutEffect(() => {
		latest.current = connect;
	});
	useEffect(() => {
		if (canvas.current === null) return;
		const started = new DesktopSession(
			canvas.current,
			(channel, wake, signal) => latest.current(channel, wake, signal),
			setState,
			{
				pasteHint,
			},
		);
		session.current = started;
		return () => {
			started.stop();
			session.current = undefined;
		};
	}, [pasteHint]);
	const said =
		state.kind === "live" || state.kind === "asleep"
			? undefined
			: state.kind === "failed"
				? t("desktopFailed", state.reason)
				: t(
						(
							{
								starting: "desktopStarting",
								reconnecting: "terminalReconnecting",
								unsupported: "desktopUnsupported",
							} as const
						)[state.kind],
					);
	return (
		<section className={styles.pane} aria-label={t("desktop")} data-cloud-desktop={state.kind}>
			<div className={styles.frame} data-dim={state.kind !== "live" || undefined}>
				<canvas ref={canvas} className={styles.screen} tabIndex={0} aria-label={t("desktop")} />
			</div>
			{state.kind === "asleep" && (
				<div className={styles.note}>
					<Button onClick={() => session.current?.wake()}>{t("wakeDesktop")}</Button>
				</div>
			)}
			{said !== undefined && (
				<Text className={styles.note} role="status">
					{said}
				</Text>
			)}
			<div className={styles.keys}>
				<Button
					density="compact"
					hierarchy="secondary"
					disabled={state.kind !== "live"}
					onMouseDown={(event) => event.preventDefault()}
					onClick={() => session.current?.paste()}
				>
					{t("paste")}
				</Button>
				<Button
					density="compact"
					hierarchy="secondary"
					disabled={state.kind !== "live"}
					onClick={() => session.current?.type()}
				>
					{t("keyboard")}
				</Button>
			</div>
		</section>
	);
}
