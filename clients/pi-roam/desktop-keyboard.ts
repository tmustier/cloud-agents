import { type DesktopFields, desktopFields, FIELD_OFFER, FIELD_REQUEST, hitsField } from "./desktop-fields.ts";
import styles from "./desktop-keyboard.module.css";
import type { Point } from "./desktop-two-fingers.ts";
import type { InputController, InputState } from "./vendor/waymote/waymote.js";

/** Whether a key only adds or removes a character at the end, so that it is still known what the remote field got. */
function isTyping({ key, ctrlKey, metaKey, altKey }: KeyboardEvent): boolean {
	return (
		!ctrlKey &&
		!metaKey &&
		!altKey &&
		(key.length === 1 || ["Backspace", "Shift", "CapsLock", "Unidentified", "Process", "Dead"].includes(key))
	);
}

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
	/** What the desktop got through this field since it was focused. An iPhone fills a password again when the field lacks it. */
	#held = "";
	#sticky: InputState["stickyModifiers"] | undefined;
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
			if (!isTyping(event) || this.#sticky?.length) this.cancel();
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
				if (event.inputType === "deleteContentBackward") {
					event.preventDefault();
					this.#erase(1);
					this.#hold(Array.from(this.#held).slice(0, -1).join(""));
				} else if (this.#sticky?.length) this.#hold("");
			},
			options,
		);
		element.addEventListener(
			"input",
			(event) => {
				if (event instanceof InputEvent && event.isComposing) return;
				const had = Array.from(this.#held);
				const has = Array.from(element.value);
				const same = had.findIndex((character, index) => character !== has[index]);
				const kept = same < 0 ? had.length : same;
				this.#erase(had.length - kept);
				this.#hold(had.slice(0, kept).join(""));
				const text = has.slice(kept).join("");
				if (text) this.#insert(text);
			},
			options,
		);
	}

	/** Call once Waymote listens to the field. It cancels what it sends to the desktop and empties the field. */
	attached(): void {
		if (!this.#touch) return;
		const { element } = this;
		const options = { signal: this.#events.signal };
		element.addEventListener(
			"keydown",
			(event) => {
				if (!event.defaultPrevented || !isTyping(event)) return;
				if (event.key === "Backspace") this.#hold(Array.from(this.#held).slice(0, -1).join(""));
				else if (event.key.length === 1) this.#hold(this.#held + event.key);
			},
			options,
		);
		element.addEventListener(
			"beforeinput",
			(event) => {
				if (event.isComposing || event.inputType !== "insertText") return;
				this.#hold(event.defaultPrevented ? this.#held + (event.data ?? "") : this.#held);
			},
			options,
		);
		element.addEventListener("compositionend", () => this.#hold(""), options);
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

	state({ state, stickyModifiers }: InputState): void {
		this.#state = state;
		this.#sticky = stickyModifiers;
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
		else this.#askToPaste();
	}

	#hold(text: string): void {
		this.#held = text;
		if (this.element.value !== text) this.element.value = text;
	}

	#askToPaste(): void {
		this.#hold("");
		this.element.dataset.paste = "";
	}

	#erase(count: number): void {
		const waiting = Array.from(this.#pending);
		const unsent = Math.min(count, waiting.length);
		this.#pending = waiting.slice(0, waiting.length - unsent).join("");
		for (let left = count - unsent; left > 0; left--) this.#input.tapKey(14);
	}

	#insert(text: string): void {
		this.#request++;
		delete this.element.dataset.paste;
		this.#hold(this.#held + text);
		this.#pending += text;
		this.#flush();
	}

	#flush(): void {
		if (!this.#pending) return;
		if (!this.#input.commitText(this.#pending)) {
			if (this.#state === "requesting") return;
			this.#askToPaste();
		}
		this.#pending = "";
	}

	cancel(): void {
		this.#request++;
		this.#focusOnClick = false;
		this.#pending = "";
		this.#hold("");
		delete this.element.dataset.paste;
	}

	dispose(): void {
		this.#socket = undefined;
		this.cancel();
		this.#events.abort();
		this.element.remove();
	}
}
