import { WaymoteSession, type WaymoteSessionState } from "./vendor/waymote/waymote.js";

export type DesktopChannel = "stream" | "control";

export type DesktopState =
	| { readonly kind: "starting" | "live" | "reconnecting" | "unsupported" }
	| { readonly kind: "failed"; readonly reason: string };

type Point = { readonly x: number; readonly y: number };
type View = { readonly scale: number; readonly x: number; readonly y: number };

const WHOLE: View = { scale: 1, x: 0, y: 0 };
const MAX_ZOOM = 5; // agent-default (not a user rule): 2026-12-23
/** Chrome on Wayland scrolls 12 pixels for each unit it is sent. */
const WHEEL_SCALE = 1 / 12;
const TAP_PX = 10; // agent-default (not a user rule): 2026-12-23

/** An agent's desktop on a canvas, from creation until `stop`. Pressing it takes the mouse and keyboard. */
export class DesktopSession {
	readonly #session: WaymoteSession;
	readonly #surface: ReturnType<WaymoteSession["attachSurface"]>;
	readonly #stops: (() => void)[] = [];
	#shown = false;
	#stopped = false;

	/** `connect` starts the desktop if need be, and opens one of its sockets. It is called again to reconnect. */
	constructor(
		canvas: HTMLCanvasElement,
		connect: (channel: DesktopChannel) => Promise<WebSocket>,
		onState: (state: DesktopState) => void,
	) {
		let problem: string | undefined;
		this.#session = new WaymoteSession({
			audio: false,
			createWebSocket: async (path) => {
				try {
					const socket = await connect(path === "/control" ? "control" : "stream");
					problem = undefined;
					return socket;
				} catch (error) {
					problem = error instanceof Error ? error.message : String(error);
					throw error;
				}
			},
		});
		this.#surface = this.#session.attachSurface({ canvas, controlOnFocus: true, clipboardAutoSync: true });
		this.#session.input.setSwapCommandControl(/Mac/.test(navigator.platform));
		const tell = ({ video }: WaymoteSessionState) => {
			if (this.#stopped) return;
			if (video.state === "connected") this.#shown = true;
			if (video.state === "connected") onState({ kind: "live" });
			else if (problem !== undefined) onState({ kind: "failed", reason: problem });
			else onState({ kind: this.#shown ? "reconnecting" : "starting" });
		};
		this.#stops.push(this.#session.on("state", tell), touches(canvas), wheel(canvas));
		if (!("VideoDecoder" in globalThis)) {
			onState({ kind: "unsupported" });
			return;
		}
		onState({ kind: "starting" });
		// An open connection keeps the sandbox running, so a page nobody sees holds none.
		const follow = () => (document.hidden ? this.#session.disconnect() : this.#session.connect());
		document.addEventListener("visibilitychange", follow);
		this.#stops.push(() => document.removeEventListener("visibilitychange", follow));
		if (!document.hidden) this.#session.connect();
	}

	/** Opens a phone's keyboard, typing into the desktop. Only works while handling a press. */
	type(): void {
		this.#surface.focusTextInput();
	}

	stop(): void {
		this.#stopped = true;
		for (const stop of this.#stops) stop();
		void this.#session.dispose();
	}
}

function scroll(canvas: HTMLCanvasElement, x: number, y: number, mode: number = WheelEvent.DOM_DELTA_PIXEL): void {
	canvas.dispatchEvent(
		new WheelEvent("wheel", {
			deltaX: x * WHEEL_SCALE,
			deltaY: y * WHEEL_SCALE,
			deltaMode: mode,
			cancelable: true,
		}),
	);
}

function wheel(canvas: HTMLCanvasElement): () => void {
	const turned = (event: WheelEvent) => {
		if (!event.isTrusted) return;
		event.stopImmediatePropagation();
		event.preventDefault();
		scroll(canvas, event.deltaX, event.deltaY, event.deltaMode);
	};
	canvas.addEventListener("wheel", turned, { capture: true, passive: false });
	return () => canvas.removeEventListener("wheel", turned, { capture: true });
}

/** Fingers on a desktop made for a mouse: a tap clicks, one finger scrolls, two zoom and move the picture. */
function touches(canvas: HTMLCanvasElement): () => void {
	const fingers = new Map<number, Point>();
	let start: Point | undefined;
	let view = WHOLE;
	const show = (next: View) => {
		const scale = Math.min(MAX_ZOOM, Math.max(1, next.scale));
		const within = (at: number, size: number) => Math.min(0, Math.max(size * (1 - scale), at));
		view = { scale, x: within(next.x, canvas.clientWidth), y: within(next.y, canvas.clientHeight) };
		canvas.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.scale})`;
	};
	const mouse = (type: string, { x, y }: Point) =>
		canvas.dispatchEvent(
			new PointerEvent(type, { clientX: x, clientY: y, button: 0, pointerType: "mouse", bubbles: true }),
		);
	const pair = () => {
		const [a, b] = [...fingers.values()];
		if (a === undefined || b === undefined) return undefined;
		return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, apart: Math.hypot(a.x - b.x, a.y - b.y) };
	};
	const down = (event: PointerEvent) => {
		if (event.pointerType !== "touch") return;
		event.stopImmediatePropagation();
		fingers.set(event.pointerId, { x: event.clientX, y: event.clientY });
		start = fingers.size === 1 ? { x: event.clientX, y: event.clientY } : undefined;
	};
	const move = (event: PointerEvent) => {
		if (event.pointerType !== "touch") return;
		event.stopImmediatePropagation();
		const from = fingers.get(event.pointerId);
		if (from === undefined) return;
		const to = { x: event.clientX, y: event.clientY };
		const before = pair();
		if (before !== undefined) {
			fingers.set(event.pointerId, to);
			const after = pair() ?? before;
			const scale = Math.min(MAX_ZOOM, Math.max(1, (view.scale * after.apart) / Math.max(1, before.apart)));
			// The canvas's place without the transform, as the point between the fingers stays under them.
			const box = canvas.getBoundingClientRect();
			const left = box.left - view.x;
			const top = box.top - view.y;
			const grown = scale / view.scale;
			show({
				scale,
				x: after.x - left - (before.x - left - view.x) * grown,
				y: after.y - top - (before.y - top - view.y) * grown,
			});
			return;
		}
		if (start !== undefined && Math.hypot(to.x - start.x, to.y - start.y) < TAP_PX) return;
		start = undefined;
		fingers.set(event.pointerId, to);
		const perPixel = canvas.width / Math.max(1, canvas.getBoundingClientRect().width);
		scroll(canvas, (from.x - to.x) * perPixel, (from.y - to.y) * perPixel);
	};
	const up = (event: PointerEvent) => {
		if (event.pointerType !== "touch") return;
		event.stopImmediatePropagation();
		fingers.delete(event.pointerId);
		const at = start;
		start = undefined;
		if (event.type !== "pointerup" || at === undefined) return;
		mouse("pointerdown", at);
		mouse("pointerup", at);
	};
	// Waymote captures the pointer that pressed, and a tap's has already left.
	const capture = canvas.setPointerCapture;
	canvas.setPointerCapture = (id) => {
		if (id !== 0) capture.call(canvas, id);
	};
	const listeners = { pointerdown: down, pointermove: move, pointerup: up, pointercancel: up };
	const types = ["pointerdown", "pointermove", "pointerup", "pointercancel"] as const;
	for (const type of types) canvas.addEventListener(type, listeners[type], { capture: true });
	return () => {
		for (const type of types) canvas.removeEventListener(type, listeners[type], { capture: true });
	};
}
