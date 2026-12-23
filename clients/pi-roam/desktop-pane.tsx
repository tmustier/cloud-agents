import { Button, Text } from "@earendil-works/elanor-react";
import { idOf, PI_WORKSPACE, type SessionId, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import {
	ComputerIcon,
	useAction,
	useMessages,
	useThing,
	useThings,
	useWorkspace,
} from "@earendil-works/pi-roam/v1/web";
import { TitleBarItem } from "@earendil-works/pi-roam/v1/web/chrome";
import {
	type SessionPartProps,
	type SideCommandsProps,
	type SidePartProps,
	useSessionSide,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { type ConnectionId, ConnectionKind } from "./contract.ts";
import { DesktopPane } from "./contract.web.ts";
import styles from "./desktop-pane.module.css";
import { type DesktopChannel, DesktopSession, type DesktopState } from "./desktop-session.ts";
import { messages } from "./messages.ts";

const NO_READ = [] as const;

type Use = NonNullable<ReturnType<typeof useConnection>>;
type Cloud = { readonly agent: string; readonly pi: WorkspaceId; readonly use: Use };
type Ask = {
	readonly session: SessionId;
	readonly children: (cloud: Cloud) => ReactNode;
	/** Shows while the agent isn't known yet, and for a session that runs elsewhere. */
	readonly otherwise: (why: "loading" | "local") => ReactNode;
};

/** Finds the agent `session` runs in, through this Pi's cloud-agents connection. */
function InCloud(ask: Ask) {
	const global = useWorkspace(PI_WORKSPACE, ["info"]);
	const info = global.kind === "ready" ? global.held.data.info : undefined;
	return info?.present === true ? <OnPi {...ask} pi={info.workspace} /> : ask.otherwise("loading");
}

function OnPi({ pi, ...ask }: Ask & { readonly pi: WorkspaceId }) {
	const connections = useThings(pi, { kind: ConnectionKind });
	if (connections.kind !== "ready") return ask.otherwise("loading");
	const row = connections.rows[0];
	const thing = row && idOf(ConnectionKind, row);
	return thing === undefined ? ask.otherwise("local") : <OnConnection {...ask} pi={pi} thing={thing} />;
}

function useConnection(pi: WorkspaceId, thing: ConnectionId) {
	const hold = useThing(ConnectionKind, pi, thing, NO_READ);
	return hold.kind === "ready" ? hold.held.can.use : undefined;
}

function OnConnection({
	session,
	children,
	otherwise,
	pi,
	thing,
}: Ask & { readonly pi: WorkspaceId; readonly thing: ConnectionId }) {
	const use = useConnection(pi, thing);
	const [agent, setAgent] = useState<string | null>();
	const { overlap } = useAction();
	useEffect(() => {
		if (use === undefined) return;
		let left = false;
		void overlap((ctx) => use.agentOf({ session }, ctx)).then((result) => {
			if (!left && result.kind === "done") setAgent(result.value.agent);
		});
		return () => {
			left = true;
		};
	}, [use, session, overlap]);
	if (agent === null) return otherwise("local");
	return agent === undefined || use === undefined ? otherwise("loading") : children({ agent, pi, use });
}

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
					connect={async (channel) => {
						const result = await overlap((ctx) => use.desktop({ workspace: pi, agent, channel }, ctx));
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

function Desktop({ connect }: { readonly connect: (channel: DesktopChannel) => Promise<WebSocket> }) {
	const { t } = useMessages(messages);
	const canvas = useRef<HTMLCanvasElement>(null);
	const session = useRef<DesktopSession | undefined>(undefined);
	const [state, setState] = useState<DesktopState>({ kind: "starting" });
	const latest = useRef(connect);
	useLayoutEffect(() => {
		latest.current = connect;
	});
	useEffect(() => {
		if (canvas.current === null) return;
		const started = new DesktopSession(canvas.current, (channel) => latest.current(channel), setState);
		session.current = started;
		return () => {
			started.stop();
			session.current = undefined;
		};
	}, []);
	const said =
		state.kind === "live"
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
					onClick={() => session.current?.type()}
				>
					{t("keyboard")}
				</Button>
			</div>
		</section>
	);
}
