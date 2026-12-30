import { type DesktopFields, desktopFields, FIELD_OFFER, FIELD_REQUEST, hitsField } from "./desktop-fields.ts";
import styles from "./desktop-keyboard.module.css";
import type { Point } from "./desktop-two-fingers.ts";
import type { InputController, InputState } from "./vendor/waymote/waymote.js";

/** A phone keyboard and its native paste target. The desktop's video has no local editable elements. */
export class DesktopKeyboard {
	readonly element = document.createElement("input");
	readonly #input: InputController;
	readonly #events = new AbortController();
	readonly #touch = navigator.maxTouchPoints > 0 || matchMedia("(pointer: coarse)").matches;
	#fields: DesktopFields | undefined;
	#socket: WebSocket | undefined;
	#request = 0;
	#focusOnClick = false;
	#pending = "";
	#state: InputState["state"] = "idle";

	constructor(canvas: HTMLCanvasElement, input: InputController, hint = "Hold here, then choose Paste") {
		this.#input = input;
		const element = this.element;
		element.className = styles.input;
		element.type = "password";
		element.tabIndex = -1;
		element.autocomplete = "off";
		element.autocapitalize = "off";
		element.setAttribute("autocorrect", "off");
		element.spellcheck = false;
		element.setAttribute("aria-label", "Remote text input");
		element.placeholder = hint;
		canvas.after(element);
		const options = { capture: true, signal: this.#events.signal };
		const cancel = () => this.cancel();
		element.addEventListener("blur", cancel, options);
		canvas.addEventListener("pointerdown", cancel, options);
		document.addEventListener("visibilitychange", cancel, options);
		if (!this.#touch) return;
		// iOS still sends a mouse click after a cancelled pointerdown. It can take focus back or hit a key as the keyboard opens.
		// After Allow Paste, though, WebKit needs that native click to bring the page back into focus.
		canvas.addEventListener(
			"touchend",
			(event) => {
				if (document.hasFocus()) event.preventDefault();
			},
			{ ...options, passive: false },
		);
		canvas.addEventListener(
			"click",
			() => {
				if (!this.#focusOnClick) return;
				this.#focusOnClick = false;
				element.focus({ preventScroll: true });
			},
			options,
		);
		const key = (event: KeyboardEvent) => {
			if (event.key === "Tab" || event.key === "Enter" || event.key === "Escape") this.cancel();
			else this.#request++;
		};
		canvas.addEventListener("keydown", key, options);
		element.addEventListener("keydown", key, options);
		const paste = (event: ClipboardEvent) => {
			event.stopImmediatePropagation();
			const text = event.clipboardData?.getData("text/plain");
			if (!text) return;
			event.preventDefault();
			this.#insert(text);
		};
		canvas.addEventListener("paste", paste, options);
		element.addEventListener("paste", paste, options);
		element.addEventListener(
			"beforeinput",
			(event) => {
				this.#request++;
				if (event.isComposing) return;
				if (event.inputType === "insertFromPaste" || event.inputType === "insertReplacementText") {
					const text = event.dataTransfer?.getData("text/plain") || event.data;
					if (text && event.cancelable) {
						event.preventDefault();
						this.#insert(text);
					}
				} else if (event.inputType === "deleteContentBackward") {
					event.preventDefault();
					if (this.#pending) this.#pending = Array.from(this.#pending).slice(0, -1).join("");
					else this.#input.tapKey(14);
				}
			},
			options,
		);
		element.addEventListener(
			"input",
			(event) => {
				if (event instanceof InputEvent && event.isComposing) return;
				const text = element.value;
				element.value = "";
				if (text) this.#insert(text);
			},
			options,
		);
	}

	watch(socket: WebSocket): void {
		if (!this.#touch || this.#events.signal.aborted) return;
		this.#socket = socket;
		this.#fields = undefined;
		socket.addEventListener("message", ({ data }) => {
			if (socket !== this.#socket || typeof data !== "string") return;
			if (data === FIELD_OFFER) socket.send(FIELD_REQUEST);
			else if (data.startsWith('{"type":"desktop-fields",')) this.#fields = desktopFields(data);
		});
		socket.addEventListener("close", () => {
			if (socket === this.#socket) {
				this.#fields = undefined;
				this.cancel();
			}
		});
	}

	/** WebKit opens the keyboard only inside the touch gesture, before the remote click can answer. */
	tapped(point: Point): void {
		if (!hitsField(this.#fields, point)) return;
		this.#focusOnClick = !document.hasFocus();
		if (!this.#focusOnClick) this.element.focus({ preventScroll: true });
	}

	state({ state }: InputState): void {
		this.#state = state;
		if (state === "active") this.#flush();
		else if (state !== "requesting") this.cancel();
	}

	async paste(): Promise<void> {
		this.element.focus({ preventScroll: true });
		const request = ++this.#request;
		let text: string | undefined;
		try {
			text = await navigator.clipboard?.readText?.();
		} catch {
			// Safari may offer native Paste even when a scripted read isn't allowed.
		}
		if (request !== this.#request || document.activeElement !== this.element) return;
		if (text) this.#insert(text);
		else this.element.dataset.paste = "";
	}

	#insert(text: string): void {
		this.#request++;
		this.element.value = "";
		delete this.element.dataset.paste;
		this.#pending += text;
		this.#flush();
	}

	#flush(): void {
		if (!this.#pending) return;
		if (!this.#input.commitText(this.#pending)) {
			if (this.#state === "requesting") return;
			this.element.dataset.paste = "";
		}
		this.#pending = "";
	}

	cancel(): void {
		this.#request++;
		this.#focusOnClick = false;
		this.#pending = "";
		this.element.value = "";
		delete this.element.dataset.paste;
	}

	dispose(): void {
		this.#socket = undefined;
		this.cancel();
		this.#events.abort();
		this.element.remove();
	}
}
