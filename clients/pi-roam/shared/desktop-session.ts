import { DESKTOP_ASLEEP } from "./desktop-fields.ts";
import { DesktopKeyboard } from "./desktop-keyboard.ts";
import { HOLD_MS, type MouseButton, type PadAct, Trackpad } from "./desktop-trackpad.ts";
import type { Point } from "./desktop-two-fingers.ts";
import { followed, pinched, type Room, resting, UNZOOMED, type Zoom } from "./desktop-zoom.ts";
import { type ReadPage, readingPage } from "./reading-page.ts";
import { WaymoteSession, type WaymoteSessionState } from "./vendor/waymote/waymote.js";

export type DesktopChannel = "stream" | "control";

export type TouchMode = "trackpad" | "direct";

export type TrackpadPointer = {
	/** Pixel offset inside the desktop screen container, matching the zoomed/letterboxed canvas. */
	readonly x: number;
	readonly y: number;
	readonly visible: boolean;
	readonly dragging: boolean;
};

export type DesktopState =
	| { readonly kind: "starting" | "live" | "reconnecting" | "asleep" | "unsupported" }
	| { readonly kind: "failed"; readonly reason: string };

export type DesktopConnectionState =
	| { readonly kind: "disconnected"; readonly needsWake: boolean; readonly asleep: boolean }
	| { readonly kind: "waking"; readonly promise: Promise<WebSocket> }
	| { readonly kind: "connecting"; readonly needsWake: boolean }
	| { readonly kind: "live" }
	| { readonly kind: "failed"; readonly reason: string; readonly needsWake: boolean };

function needsWakeOf(state: DesktopConnectionState): boolean {
	switch (state.kind) {
		case "disconnected":
		case "connecting":
		case "failed":
			return state.needsWake;
		case "waking":
			return true;
		case "live":
			return false;
	}
}

function isAsleep(state: DesktopConnectionState): boolean {
	return state.kind === "disconnected" && state.asleep;
}

function whileVisible(start: ReadPage): () => void {
	const tab = new AbortController();
	readingPage(tab.signal).whileReading(start);
	return () => tab.abort();
}

export type DesktopCallbacks = {
	readonly whileReading?: (start: ReadPage) => () => void;
	readonly pasteHint?: string;
	readonly onPointer?: (pointer: TrackpadPointer) => void;
	readonly onModifiers?: (keys: readonly number[]) => void;
};

const MAX_ZOOM = 6; // agent-default (not a user rule): 2026-12-23
/** Chrome on Wayland scrolls 12 pixels for each unit it is sent. */
const WHEEL_SCALE = 1 / 12;
const TAP_PX = 10; // agent-default (not a user rule): 2026-12-23

/** Linux key codes for the mobile key strip (matching Waymote's key map). */
export const DESKTOP_KEYS = {
	esc: 1,
	tab: 15,
	ctrl: 29,
	shift: 42,
	alt: 56,
	up: 103,
	left: 105,
	right: 106,
	down: 108,
} as const;

/** An agent's desktop on a canvas, from creation until `stop`. Pressing it takes the mouse and keyboard. */
export class DesktopSession {
	readonly #session: WaymoteSession;
	readonly #surface: ReturnType<WaymoteSession["attachSurface"]>;
	readonly #keyboard: DesktopKeyboard | undefined;
	readonly #stops: (() => void)[] = [];
	readonly #touch: TouchController;
	readonly #canWake: boolean;
	#sticky: readonly number[] = [];
	#shown = false;
	#stopped = false;
	#connection: DesktopConnectionState;
	#reading: AbortSignal | undefined;

	/** `connect` wakes the desktop with the first socket of an explicit visit; the other channel waits for it. */
	constructor(
		canvas: HTMLCanvasElement,
		connect: (channel: DesktopChannel, wake: boolean, signal: AbortSignal) => Promise<WebSocket>,
		onState: (state: DesktopState) => void,
		callbacks: DesktopCallbacks = {},
	) {
		this.#canWake = canvas.tabIndex >= 0;
		this.#connection = { kind: "disconnected", needsWake: this.#canWake, asleep: false };
		const open = async (channel: DesktopChannel, signal: AbortSignal) => {
			const state = this.#connection;
			if (this.#canWake && state.kind !== "waking" && state.kind !== "live" && state.needsWake) {
				const promise = connect(channel, true, signal);
				this.#connection = { kind: "waking", promise };
				const socket = await promise;
				if (this.#connection.kind === "waking" && this.#connection.promise === promise) {
					this.#connection = { kind: "connecting", needsWake: false };
				}
				return socket;
			}
			if (state.kind === "waking") {
				await state.promise;
				signal.throwIfAborted();
				if (isAsleep(this.#connection)) throw new DOMException("Desktop asleep", "AbortError");
			} else if (state.kind === "disconnected" || state.kind === "failed") {
				this.#connection = { kind: "connecting", needsWake: false };
			}
			return connect(channel, false, signal);
		};
		this.#session = new WaymoteSession({
			audio: false,
			createWebSocket: async (path) => {
				const signal = this.#reading;
				if (!signal) throw new DOMException("Desktop closed", "AbortError");
				try {
					const socket = await open(path === "/control" ? "control" : "stream", signal);
					if (signal.aborted) {
						socket.close();
						signal.throwIfAborted();
					}
					socket.addEventListener(
						"message",
						({ data }) => {
							if (data !== DESKTOP_ASLEEP || this.#stopped || isAsleep(this.#connection)) return;
							this.#connection = { kind: "disconnected", needsWake: false, asleep: true };
							this.#session.disconnect();
							onState({ kind: "asleep" });
						},
						{ signal },
					);
					if (this.#connection.kind === "failed") {
						this.#connection = { kind: "connecting", needsWake: this.#connection.needsWake };
					}
					if (path === "/control") this.#keyboard?.watch(socket);
					return socket;
				} catch (error) {
					if (!signal.aborted) {
						const reason = error instanceof Error ? error.message : String(error);
						this.#connection = {
							kind: "failed",
							reason,
							needsWake: this.#canWake && needsWakeOf(this.#connection),
						};
					}
					throw error;
				}
			},
		});
		if (canvas.tabIndex >= 0) this.#keyboard = new DesktopKeyboard(canvas, this.#session.input, callbacks.pasteHint);
		this.#surface = this.#session.attachSurface({
			canvas,
			textInputElement: this.#keyboard?.element ?? document.createElement("input"),
			controlOnFocus: this.#keyboard !== undefined,
			clipboardAutoSync: this.#keyboard !== undefined,
		});
		this.#keyboard?.attached();
		this.#session.input.setSwapCommandControl(/Mac/.test(navigator.platform));
		const tell = ({ video, input }: WaymoteSessionState) => {
			if (this.#stopped) return;
			if (input.state !== "active" && input.state !== "requesting") this.#touch.controlLost();
			this.#keyboard?.state(input);
			const nextSticky = input.stickyModifiers ?? [];
			if (
				nextSticky.length !== this.#sticky.length ||
				nextSticky.some((key, index) => key !== this.#sticky[index])
			) {
				this.#sticky = nextSticky;
				callbacks.onModifiers?.(nextSticky);
			}
			if (isAsleep(this.#connection)) return;
			if (video.state === "connected") {
				this.#shown = true;
				this.#connection = { kind: "live" };
				onState({ kind: "live" });
			} else if (this.#connection.kind === "failed") {
				onState({ kind: "failed", reason: this.#connection.reason });
			} else {
				if (this.#connection.kind === "live") {
					this.#connection = { kind: "connecting", needsWake: false };
				}
				onState({ kind: this.#shown ? "reconnecting" : "starting" });
			}
		};
		this.#touch = createTouchController(
			canvas,
			() => this.#session.input.acquire(),
			(point) => this.#keyboard?.tapped(point),
			callbacks.onPointer,
		);
		this.#stops.push(this.#session.on("state", tell), () => this.#touch.dispose(), wheel(canvas));
		if (!("VideoDecoder" in globalThis)) {
			onState({ kind: "unsupported" });
			return;
		}
		onState({ kind: "starting" });
		const follow = callbacks.whileReading ?? whileVisible;
		this.#stops.push(
			follow((signal) => {
				this.#reading = signal;
				signal.addEventListener(
					"abort",
					() => {
						this.#reading = undefined;
						this.#connection = {
							kind: "disconnected",
							needsWake: this.#canWake && this.#connection.kind !== "waking" && needsWakeOf(this.#connection),
							asleep: isAsleep(this.#connection),
						};
						this.#keyboard?.cancel();
						this.#session.disconnect();
					},
					{ once: true },
				);
				if (!isAsleep(this.#connection)) this.#session.connect();
			}),
		);
	}

	get connectionState(): DesktopConnectionState {
		return this.#connection;
	}

	wake(): void {
		if (this.#stopped || !isAsleep(this.#connection)) return;
		if (this.#reading) {
			this.#connection = { kind: "connecting", needsWake: this.#canWake };
			this.#session.connect();
		} else {
			this.#connection = { kind: "disconnected", needsWake: this.#canWake, asleep: false };
		}
	}

	/** Opens a phone's keyboard, typing into the desktop. Only works while handling a press. */
	type(): void {
		this.#session.input.acquire();
		this.#surface.focusTextInput();
	}

	paste(): void {
		void this.#keyboard?.paste();
	}

	setTouchMode(mode: TouchMode): void {
		this.#touch.setMode(mode);
	}

	setDragHold(held: boolean): void {
		this.#touch.setDragHold(held);
	}

	tapKey(linuxCode: number): void {
		this.#keyboard?.cancel();
		this.#session.input.acquire();
		this.#session.input.tapKey(linuxCode);
	}

	toggleModifier(linuxCode: number): void {
		this.#session.input.acquire();
		const next = this.#sticky.includes(linuxCode)
			? this.#sticky.filter((key) => key !== linuxCode)
			: [...this.#sticky, linuxCode];
		this.#session.input.setStickyModifiers(next);
	}

	resetZoom(): void {
		this.#touch.resetZoom();
	}

	stop(): void {
		this.#stopped = true;
		for (const stop of this.#stops) stop();
		void this.#session.dispose();
		this.#keyboard?.dispose();
	}
}

type TouchController = {
	controlLost(): void;
	setMode(mode: TouchMode): void;
	setDragHold(held: boolean): void;
	resetZoom(): void;
	dispose(): void;
};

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

/** Measures the rendered `object-fit: contain` video rectangle inside `canvas` (untransformed). */
function videoRect(canvas: HTMLCanvasElement): { left: number; top: number; width: number; height: number } {
	const paneWidth = Math.max(1, canvas.clientWidth);
	const paneHeight = Math.max(1, canvas.clientHeight);
	const vw = canvas.width || paneWidth;
	const vh = canvas.height || paneHeight;
	const aspect = vw / vh;
	const paneAspect = paneWidth / paneHeight;
	if (paneAspect > aspect) {
		const width = paneHeight * aspect;
		return { left: (paneWidth - width) / 2, top: 0, width, height: paneHeight };
	}
	const height = paneWidth / aspect;
	return { left: 0, top: (paneHeight - height) / 2, width: paneWidth, height };
}

function createTouchController(
	canvas: HTMLCanvasElement,
	acquire: () => void,
	tapped: (point: Point) => void,
	onPointer?: (pointer: TrackpadPointer) => void,
): TouchController {
	let mode: TouchMode = "direct";
	let zoom: Zoom = UNZOOMED;
	let pinchBase: Zoom = UNZOOMED;
	let cursor: Point = { x: 0.5, y: 0.5 };
	let cursorVisible = false;
	let dragging = false;
	let dragLock = false;
	let holdTimer: ReturnType<typeof setTimeout> | undefined;
	let rafId = 0;

	const directFingers = new Map<number, Point>();
	let directStart: Point | undefined;
	let pinching = false;

	const room = (): Room => {
		const rect = videoRect(canvas);
		return {
			pane: { width: Math.max(1, canvas.clientWidth), height: Math.max(1, canvas.clientHeight) },
			picture: { width: rect.width, height: rect.height },
		};
	};

	const notifyPointer = () => {
		const client = cursorClient();
		const parent = canvas.parentElement?.getBoundingClientRect() ?? canvas.getBoundingClientRect();
		onPointer?.({
			x: client.x - parent.left,
			y: client.y - parent.top,
			visible: cursorVisible && mode === "trackpad",
			dragging: dragging || dragLock,
		});
	};

	const applyZoom = (next: Zoom) => {
		zoom = next;
		const pw = Math.max(1, canvas.clientWidth);
		const ph = Math.max(1, canvas.clientHeight);
		// Transform origin is top-left (0 0); convert centered zoom (x, y from pane center) to top-left translate.
		const tx = next.x + (pw * (1 - next.scale)) / 2;
		const ty = next.y + (ph * (1 - next.scale)) / 2;
		canvas.style.transform =
			next.scale === 1 && next.x === 0 && next.y === 0 ? "" : `translate(${tx}px, ${ty}px) scale(${next.scale})`;
	};

	/** Converts normalized video coordinates (0..1) to viewport clientX/clientY under the current zoom. */
	const cursorClient = (): Point => {
		const box = canvas.getBoundingClientRect();
		const rect = videoRect(canvas);
		const pw = Math.max(1, canvas.clientWidth);
		const ph = Math.max(1, canvas.clientHeight);
		const localX = rect.left + cursor.x * rect.width;
		const localY = rect.top + cursor.y * rect.height;
		return {
			x: box.left + (localX / pw) * box.width,
			y: box.top + (localY / ph) * box.height,
		};
	};

	const videoPoint = (client: Point): Point | undefined => {
		const box = canvas.getBoundingClientRect();
		const rect = videoRect(canvas);
		const x = (((client.x - box.left) / box.width) * canvas.clientWidth - rect.left) / rect.width;
		const y = (((client.y - box.top) / box.height) * canvas.clientHeight - rect.top) / rect.height;
		return x >= 0 && x <= 1 && y >= 0 && y <= 1 ? { x, y } : undefined;
	};

	const mouse = (type: string, at: Point, button: MouseButton = 0) => {
		canvas.dispatchEvent(
			new PointerEvent(type, {
				clientX: at.x,
				clientY: at.y,
				button,
				buttons: type === "pointerdown" ? (button === 0 ? 1 : button === 2 ? 2 : 4) : 0,
				pointerType: "mouse",
				bubbles: true,
			}),
		);
	};

	const paneCenter = (client: Point): Point => {
		const parent = canvas.parentElement?.getBoundingClientRect() ?? canvas.getBoundingClientRect();
		return {
			x: client.x - (parent.left + parent.width / 2),
			y: client.y - (parent.top + parent.height / 2),
		};
	};

	const clearHold = () => {
		clearTimeout(holdTimer);
		holdTimer = undefined;
	};

	const scheduleHold = () => {
		clearHold();
		holdTimer = setTimeout(() => {
			holdTimer = undefined;
			if (trackpad.rested(performance.now())) {
				scheduleHold();
			}
		}, HOLD_MS);
	};

	const handlePad = (act: PadAct) => {
		if (act.do !== "release" && act.do !== "leave") acquire();
		cursorVisible = true;
		switch (act.do) {
			case "by": {
				const rect = videoRect(canvas);
				const scale = Math.max(1, zoom.scale);
				cursor = {
					x: Math.min(1, Math.max(0, cursor.x + act.dx / (rect.width * scale))),
					y: Math.min(1, Math.max(0, cursor.y + act.dy / (rect.height * scale))),
				};
				if (zoom.scale > 1) {
					applyZoom(followed(zoom, cursor, room()));
				}
				mouse("pointermove", cursorClient());
				notifyPointer();
				return;
			}
			case "click": {
				const at = cursorClient();
				mouse("pointermove", at);
				if (dragLock && act.button === 0) {
					dragLock = false;
					mouse("pointerup", at, 0);
					notifyPointer();
					return;
				}
				mouse("pointerdown", at, act.button);
				mouse("pointerup", at, act.button);
				if (act.button === 0) tapped(cursor);
				notifyPointer();
				return;
			}
			case "hold": {
				if (!dragging && !dragLock) {
					dragging = true;
					navigator.vibrate?.(15);
					mouse("pointerdown", cursorClient(), 0);
					notifyPointer();
				}
				return;
			}
			case "release": {
				if (dragging) {
					dragging = false;
					if (!dragLock) {
						mouse("pointerup", cursorClient(), 0);
					}
					notifyPointer();
				}
				return;
			}
			case "scroll": {
				const perPixel = canvas.width / Math.max(1, canvas.getBoundingClientRect().width);
				mouse("pointermove", cursorClient());
				scroll(canvas, act.dx * perPixel, act.dy * perPixel);
				return;
			}
			case "zoom": {
				if (act.begins) pinchBase = zoom;
				applyZoom(pinched(pinchBase, paneCenter(act.from), paneCenter(act.to), act.scale, room()));
				notifyPointer();
				return;
			}
			case "leave": {
				applyZoom(resting(zoom, room()));
				notifyPointer();
				return;
			}
		}
	};

	const trackpad = new Trackpad(handlePad);

	const requestFrame = () => {
		if (rafId !== 0) return;
		rafId = requestAnimationFrame(() => {
			rafId = 0;
			trackpad.frame();
		});
	};

	const directPair = () => {
		const [a, b] = [...directFingers.values()];
		if (a === undefined || b === undefined) return undefined;
		return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, apart: Math.hypot(a.x - b.x, a.y - b.y) };
	};

	const down = (event: PointerEvent) => {
		if (event.pointerType !== "touch") return;
		// Compatibility mouse events would focus the canvas again after the keyboard opened on pointerup.
		event.preventDefault();
		event.stopImmediatePropagation();
		if (mode === "trackpad") {
			trackpad.down(event.pointerId, { x: event.clientX, y: event.clientY }, event.timeStamp);
			scheduleHold();
			return;
		}
		const at = { x: event.clientX, y: event.clientY };
		directFingers.set(event.pointerId, at);
		pinching = directFingers.size > 1;
		directStart = pinching ? undefined : at;
		if (!pinching && videoPoint(at)) {
			acquire();
			mouse("pointermove", at);
		}
	};

	const move = (event: PointerEvent) => {
		if (event.pointerType !== "touch") return;
		event.stopImmediatePropagation();
		if (mode === "trackpad") {
			trackpad.move(event.pointerId, { x: event.clientX, y: event.clientY }, event.timeStamp);
			requestFrame();
			return;
		}
		const from = directFingers.get(event.pointerId);
		if (from === undefined) return;
		const to = { x: event.clientX, y: event.clientY };
		const before = directPair();
		if (before !== undefined) {
			directFingers.set(event.pointerId, to);
			const after = directPair() ?? before;
			const factor =
				Math.min(MAX_ZOOM, Math.max(1, (zoom.scale * after.apart) / Math.max(1, before.apart))) / zoom.scale;
			applyZoom(pinched(zoom, paneCenter(before), paneCenter(after), factor, room()));
			return;
		}
		if (pinching) return;
		if (directStart !== undefined && Math.hypot(to.x - directStart.x, to.y - directStart.y) < TAP_PX) return;
		directStart = undefined;
		directFingers.set(event.pointerId, to);
		if (videoPoint(to)) mouse("pointermove", to);
		const perPixel = canvas.width / Math.max(1, canvas.getBoundingClientRect().width);
		scroll(canvas, (from.x - to.x) * perPixel, (from.y - to.y) * perPixel);
	};

	const up = (event: PointerEvent) => {
		if (event.pointerType !== "touch") return;
		event.stopImmediatePropagation();
		if (mode === "trackpad") {
			clearHold();
			if (event.type === "pointercancel") trackpad.cancel();
			else trackpad.up(event.pointerId, event.timeStamp);
			return;
		}
		directFingers.delete(event.pointerId);
		if (directFingers.size === 0) {
			pinching = false;
			applyZoom(resting(zoom, room()));
		}
		const at = directStart;
		directStart = undefined;
		if (event.type !== "pointerup" || at === undefined) return;
		const point = videoPoint(at);
		if (!point) return;
		cursor = point;
		mouse("pointerdown", at, 0);
		mouse("pointerup", at, 0);
		tapped(point);
	};

	// Waymote captures the pointer that pressed, and a synthetic mouse tap's pointerId is 0.
	const capture = canvas.setPointerCapture;
	canvas.setPointerCapture = (id) => {
		if (id !== 0) capture.call(canvas, id);
	};
	const size = new ResizeObserver(() => {
		if (zoom.scale > 1) applyZoom(followed(zoom, cursor, room()));
		if (cursorVisible) notifyPointer();
	});
	size.observe(canvas);
	const listeners = { pointerdown: down, pointermove: move, pointerup: up, pointercancel: up };
	const types = ["pointerdown", "pointermove", "pointerup", "pointercancel"] as const;
	for (const type of types) canvas.addEventListener(type, listeners[type], { capture: true });

	const cancel = () => {
		clearHold();
		if (rafId !== 0) cancelAnimationFrame(rafId);
		rafId = 0;
		directFingers.clear();
		directStart = undefined;
		pinching = false;
		trackpad.cancel();
		if (dragLock) {
			dragLock = false;
			mouse("pointerup", cursorClient(), 0);
		}
	};

	return {
		controlLost() {
			const held = dragging || dragLock;
			cancel();
			if (dragging) {
				dragging = false;
				mouse("pointerup", cursorClient(), 0);
			}
			if (held) notifyPointer();
		},
		setMode(next: TouchMode) {
			if (mode === next) return;
			cancel();
			mode = next;
			notifyPointer();
		},
		setDragHold(held: boolean) {
			if (dragLock === held) return;
			acquire();
			dragLock = held;
			cursorVisible = true;
			const at = cursorClient();
			mouse("pointermove", at);
			mouse(held ? "pointerdown" : "pointerup", at, 0);
			notifyPointer();
		},
		resetZoom() {
			applyZoom(UNZOOMED);
			notifyPointer();
		},
		dispose() {
			size.disconnect();
			canvas.setPointerCapture = capture;
			cancel();
			for (const type of types) canvas.removeEventListener(type, listeners[type], { capture: true });
		},
	};
}
