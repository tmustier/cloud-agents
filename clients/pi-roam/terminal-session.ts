import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import { CLOSED, type TerminalClientMessage, type TerminalServerMessage } from "./terminal-protocol.ts";

const RETRY_MS = 1_000; // agent-default (not a user rule): 2026-12-22
const RETRY_MAX_MS = 15_000; // agent-default (not a user rule): 2026-12-22
const PING_MS = 20_000; // agent-default (not a user rule): 2026-12-22
const SILENT_MS = 65_000; // agent-default (not a user rule): 2026-12-22
const ACK_BYTES = 64 * 1024;
const ACK_MS = 50;
const SCROLLBACK = 10_000; // agent-default (not a user rule): 2026-12-22

export type TerminalState =
	| { readonly kind: "starting" | "live" | "reconnecting" | "elsewhere" | "forbidden" }
	| { readonly kind: "exited"; readonly code: number }
	| { readonly kind: "failed"; readonly reason: string };

/** An agent's terminal on the page, from creation until `stop`. */
export class TerminalSession {
	readonly #address: () => Promise<string>;
	readonly #onState: (state: TerminalState) => void;
	readonly #terminal: Terminal;
	readonly #fit = new FitAddon();
	readonly #stops: (() => void)[] = [];
	#socket: WebSocket | undefined;
	#attempt = 0;
	#wait = RETRY_MS;
	#retry: ReturnType<typeof setTimeout> | undefined;
	/** The shell takes keys: its recent output is drawn, so an answer to an old query in it can't be typed. */
	#typing = false;
	#stopped = false;
	#shown = 0;
	#ack: ReturnType<typeof setTimeout> | undefined;

	/** `address` answers a new single-use address for each connection. */
	constructor(place: HTMLElement, address: () => Promise<string>, onState: (state: TerminalState) => void) {
		this.#address = address;
		this.#onState = onState;
		this.#terminal = new Terminal({
			fontFamily: "ui-monospace, Menlo, monospace",
			fontSize: 12,
			cursorBlink: true,
			scrollback: SCROLLBACK,
			macOptionIsMeta: true,
			theme: themeAt(place),
		});
		this.#terminal.loadAddon(this.#fit);
		this.#stops.push(adoptStyles(place));
		this.#terminal.open(place);
		this.#fit.fit();
		const input = (data: string) => this.#type(new TextEncoder().encode(data));
		this.#terminal.onData(input);
		this.#terminal.onBinary((data) => this.#type(Uint8Array.from(data, (char) => char.charCodeAt(0))));
		this.#terminal.onResize(({ cols, rows }) => this.#tell({ type: "resize", cols, rows }));
		const resized = new ResizeObserver(() => this.#fit.fit());
		resized.observe(place);
		const recolored = new MutationObserver(() => {
			this.#terminal.options.theme = themeAt(place);
		});
		recolored.observe(document.documentElement, { attributes: true, attributeFilter: ["data-color-scheme"] });
		const ping = setInterval(() => this.#tell({ type: "ping" }), PING_MS);
		this.#stops.push(
			() => resized.disconnect(),
			() => recolored.disconnect(),
			() => clearInterval(ping),
		);
		this.connect();
	}

	focus(): void {
		this.#terminal.focus();
	}

	/** Types `keys` as if pressed. */
	press(keys: string): void {
		this.#type(new TextEncoder().encode(keys));
		this.focus();
	}

	/** Connects, again after an end the person has seen. */
	connect(): void {
		this.#wait = RETRY_MS;
		this.#onState({ kind: "starting" });
		void this.#open();
	}

	stop(): void {
		this.#stopped = true;
		this.#attempt++;
		clearTimeout(this.#retry);
		clearTimeout(this.#ack);
		this.#socket?.close();
		for (const stop of this.#stops) stop();
		this.#terminal.dispose();
	}

	async #open(): Promise<void> {
		const attempt = ++this.#attempt;
		clearTimeout(this.#retry);
		let address: string;
		try {
			address = await this.#address();
		} catch (error) {
			if (attempt === this.#attempt) this.#again(error instanceof Error ? error.message : String(error));
			return;
		}
		if (attempt !== this.#attempt) return;
		const url = new URL(address, location.href);
		url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
		url.searchParams.set("cols", String(this.#terminal.cols));
		url.searchParams.set("rows", String(this.#terminal.rows));
		const socket = new WebSocket(url);
		socket.binaryType = "arraybuffer";
		this.#socket = socket;
		let silent: ReturnType<typeof setTimeout> | undefined;
		const heard = () => {
			clearTimeout(silent);
			silent = setTimeout(() => lost(1006), SILENT_MS);
		};
		let last: TerminalState | undefined;
		const lost = (code: number) => {
			clearTimeout(silent);
			if (attempt !== this.#attempt) return;
			this.#attempt++;
			this.#typing = false;
			socket.close();
			if (code === CLOSED.elsewhere) this.#onState({ kind: "elsewhere" });
			else if (code === CLOSED.forbidden) this.#onState({ kind: "forbidden" });
			else if (last !== undefined) this.#onState(last);
			else this.#again();
		};
		heard();
		socket.onclose = (event) => lost(event.code);
		socket.onmessage = ({ data }) => {
			if (attempt !== this.#attempt) return;
			heard();
			if (typeof data !== "string") {
				const bytes = new Uint8Array(data as ArrayBuffer);
				this.#terminal.write(bytes, () => this.#acknowledge(socket, bytes.byteLength));
				return;
			}
			const message = JSON.parse(data) as TerminalServerMessage;
			if (message.type === "attached") {
				this.#shown = 0;
				this.#terminal.reset();
			} else if (message.type === "live") {
				this.#terminal.write("", () => {
					if (attempt !== this.#attempt) return;
					this.#wait = RETRY_MS;
					this.#typing = true;
					// The size may have changed while the sandbox started.
					this.#tell({ type: "resize", cols: this.#terminal.cols, rows: this.#terminal.rows });
					this.#onState({ kind: "live" });
				});
			} else if (message.type === "exit") {
				last = { kind: "exited", code: message.code };
			} else if (message.type === "failed") {
				last = { kind: "failed", reason: message.reason };
			}
		};
	}

	#again(reason?: string): void {
		if (this.#stopped) return;
		this.#onState(reason === undefined ? { kind: "reconnecting" } : { kind: "failed", reason });
		this.#retry = setTimeout(() => void this.#open(), this.#wait);
		this.#wait = Math.min(this.#wait * 2, RETRY_MAX_MS);
	}

	#type(bytes: Uint8Array<ArrayBuffer>): void {
		if (this.#typing && this.#socket?.readyState === WebSocket.OPEN) this.#socket.send(bytes);
	}

	#tell(message: TerminalClientMessage): void {
		if (this.#socket?.readyState === WebSocket.OPEN) this.#socket.send(JSON.stringify(message));
	}

	#acknowledge(socket: WebSocket, bytes: number): void {
		if (socket !== this.#socket) return;
		this.#shown += bytes;
		const flush = () => {
			clearTimeout(this.#ack);
			this.#ack = undefined;
			if (this.#shown > 0) this.#tell({ type: "ack", bytes: this.#shown });
			this.#shown = 0;
		};
		if (this.#shown >= ACK_BYTES) flush();
		else this.#ack ??= setTimeout(flush, ACK_MS);
	}
}

/**
 * xterm writes its rules into `<style>` elements and 24-bit colors into `style` attributes, both of which the page's
 * CSP refuses. The same rules in constructed sheets, and the same colors set through `element.style`, are allowed.
 */
function adoptStyles(place: HTMLElement): () => void {
	let mine: CSSStyleSheet[] = [];
	const share = (sheets: CSSStyleSheet[]) => {
		const others = document.adoptedStyleSheets.filter((sheet) => !mine.includes(sheet));
		mine = sheets;
		document.adoptedStyleSheets = [...others, ...mine];
	};
	const observer = new MutationObserver((changes) => {
		let ruled = false;
		for (const { target, addedNodes, removedNodes } of changes) {
			ruled ||= [target, ...addedNodes, ...removedNodes].some((node) => node instanceof HTMLStyleElement);
			for (const node of addedNodes) {
				if (!(node instanceof HTMLElement)) continue;
				for (const element of [node, ...node.querySelectorAll<HTMLElement>("[style]")]) {
					const refused = element.style.length === 0 ? element.getAttribute("style") : null;
					if (refused !== null) element.style.cssText = refused;
				}
			}
		}
		if (!ruled) return;
		share(
			[...place.querySelectorAll("style")].map((element) => {
				const sheet = new CSSStyleSheet();
				sheet.replaceSync(element.textContent ?? "");
				return sheet;
			}),
		);
	});
	observer.observe(place, { childList: true, subtree: true, characterData: true });
	return () => {
		observer.disconnect();
		share([]);
	};
}

function themeAt(place: HTMLElement) {
	const background = hexOf(place, "--semantic-color-background-canvas");
	const foreground = hexOf(place, "--semantic-color-text-primary");
	const light = luminance(background) > luminance(foreground);
	return {
		background,
		foreground,
		cursor: foreground,
		cursorAccent: background,
		selectionBackground: light ? "#0060c038" : "#6ab0ff48",
		...(light ? LIGHT : DARK),
	};
}

const LIGHT = {
	black: "#24292f",
	red: "#b3261e",
	green: "#1a6b37",
	yellow: "#7d5200",
	blue: "#0a58b5",
	magenta: "#8330a8",
	cyan: "#0b6a75",
	white: "#6e7781",
	brightBlack: "#57606a",
	brightRed: "#8f1d17",
	brightGreen: "#125229",
	brightYellow: "#5f3e00",
	brightBlue: "#083f85",
	brightMagenta: "#64217f",
	brightCyan: "#07505a",
	brightWhite: "#424a53",
};

const DARK = {
	black: "#3b4048",
	red: "#ff8078",
	green: "#6fd08c",
	yellow: "#e5b95c",
	blue: "#79b4ff",
	magenta: "#d79bf2",
	cyan: "#66cfd9",
	white: "#d0d5db",
	brightBlack: "#8b939e",
	brightRed: "#ffa49e",
	brightGreen: "#95e2ab",
	brightYellow: "#f3d182",
	brightBlue: "#a3ccff",
	brightMagenta: "#e6bdf8",
	brightCyan: "#93e2ea",
	brightWhite: "#ffffff",
};

/** A color property as #rrggbb, whatever color space it is written in. */
function hexOf(place: HTMLElement, property: string): string {
	const probe = document.createElement("span");
	probe.style.color = `var(${property})`;
	place.append(probe);
	const color = getComputedStyle(probe).color;
	probe.remove();
	const canvas = document.createElement("canvas");
	canvas.width = 1;
	canvas.height = 1;
	const drawing = canvas.getContext("2d");
	if (drawing === null) return "#000000";
	drawing.fillStyle = color;
	drawing.fillRect(0, 0, 1, 1);
	const [r = 0, g = 0, b = 0] = drawing.getImageData(0, 0, 1, 1).data;
	return `#${[r, g, b].map((part) => part.toString(16).padStart(2, "0")).join("")}`;
}

function luminance(hex: string): number {
	const [r = 0, g = 0, b = 0] = [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16));
	return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
